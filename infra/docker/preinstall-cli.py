"""Build the read-only CLI roots for the pinned DSH plugins. Never runs in a user home."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import gzip
import os
import platform
import subprocess
import tarfile
import zipfile

ROOT = Path('/opt/workthink/cli')
MODULES = ROOT.parent / 'node_modules'
CACHE = Path('/var/cache/workthink-cli')
DWS = 'https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/releases/download/v1.0.71/'
# Archive pins from @deepseek-ai/dsh-dingtalk 0.3.0-rc.1.
MACHINES = {
    'x86_64': ('x64', 'x86_64', 'amd64', '5fbd26ca9861cefef071b02c0bde05826abb9bc48226bc4644d8f6d3d34dce2f'),
    'aarch64': ('arm64', 'ARM64', 'arm64', '615b8d5eea72961b008b4b5cbc7c734c6ef88e5d4615e0320deba067cd48d851'),
}


def download(url, digest, selection=None):
    def checked(file):
        if file.stat().st_size > 50000000:
            raise ValueError('Oversized CLI archive')
        if selection:
            return read_guides(file, digest, *selection)
        if sha256(file.read_bytes()).hexdigest() != digest:
            raise ValueError('Unexpected CLI archive checksum: ' + url)

    path = CACHE / digest
    if path.is_file():
        try:
            return checked(path) or path
        except (ValueError, OSError, EOFError, tarfile.TarError):
            pass
    temp = path.with_suffix('.part')
    subprocess.run(['curl', '-fsSL', '--proto', '=https', '--proto-redir', '=https',
                    '--retry', '3', '--max-time', '180', '--max-filesize', '50000000',
                    '--output', str(temp), url], check=True)
    files = checked(temp)
    temp.replace(path)
    return files or path


def guide(app, name, content):
    if '\\' in name or any(part in ('', '.', '..') for part in name.split('/')):
        raise ValueError('Invalid guide path')
    path = ROOT / app / 'guides' / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('xb') as output:
        output.write(content)


def read_guides(archive, digest, prefix, size):
    # Match DSH upstreamSkills: GitHub may recompress the same commit.
    with gzip.open(archive) as stream:
        data = stream.read(64000001)
    if len(data) > 64000000:
        raise ValueError('Oversized guide archive')
    files = {}
    root = None
    with tarfile.open(fileobj=BytesIO(data), mode='r:') as tar:
        for count, entry in enumerate(tar, 1):
            top, _, name = entry.name.partition('/')
            root = root or top
            if count > 20000 or top != root or '\\' in entry.name or any(
                    part in ('', '.', '..') for part in entry.name.split('/')):
                raise ValueError('Invalid upstream archive')
            if entry.isdir() or (name != 'LICENSE' and not name.startswith(prefix)):
                continue
            # DSH's Tencent Meeting selection excludes the upstream bootstrap script.
            if name == 'skills/tmeet-skill/scripts/agent_init.py':
                continue
            if not entry.isfile() or entry.issparse() or name in files or not 0 <= entry.size <= size:
                raise ValueError('Invalid upstream guide')
            size -= entry.size
            files[name] = tar.extractfile(entry).read()
    checksum = sha256()
    for name, content in sorted(files.items()):
        checksum.update(f'{name}\0{len(content)}\0'.encode())
        checksum.update(content)
    if size or 'LICENSE' not in files or checksum.hexdigest() != digest:
        raise ValueError('Unexpected guide content')
    return files


def upstream(app, repo, commit, digest, prefix, size):
    files = download(f'https://codeload.github.com/{repo}/tar.gz/{commit}', digest, (prefix, size))
    for name, content in files.items():
        guide(app, name, content)


def prepare():
    wecom, tmeet, arch, digest = MACHINES[platform.machine()]
    for app, program, source in [
        ('feishu', 'lark-cli', '@larksuite/cli/bin/lark-cli'),
        ('wecom', 'wecom-cli', f'@wecom/cli-linux-{wecom}/bin/wecom-cli'),
        ('tencent-meeting', 'tmeet', f'@tencentcloud/tmeet/dist/tmeet-Linux-{tmeet}'),
    ]:
        exe = ROOT / app / 'bin' / program
        exe.parent.mkdir(parents=True)
        exe.symlink_to(MODULES / source)
        if not exe.is_file() or not os.access(exe, os.X_OK):
            raise ValueError(f'Missing bundled {program}')

    upstream('wecom', 'WecomTeam/wecom-cli', '078e7e10c2c815734892d60b915f155d39e6687b',
             '213495df5c3a7285cd8f6e956bea9f9be8b325315acb189774438c371e017e67', 'skills/', 2021517)
    upstream('tencent-meeting', 'TencentCloud/tencentmeeting-cli', 'fae35f62615d2b9edf2fa3683957bbaab872e00b',
             '67226c613c4e0ac4013b2dec9b5c1d11d445d0e067f8cee787de7bff95745caf', 'skills/tmeet-skill/', 190307)

    base = ROOT / 'dingtalk'
    exe = base / 'bin/dws'
    exe.parent.mkdir(parents=True)
    with tarfile.open(download(DWS + f'dws-linux-{arch}.tar.gz', digest)) as tar:
        member = tar.getmember('./dws')
        if not member.isfile():
            raise ValueError('Missing dws')
        exe.write_bytes(tar.extractfile(member).read())
        exe.chmod(0o555)
    with zipfile.ZipFile(download(DWS + 'dws-skills.zip',
            '34957be184831f82ef6419e7ca95c1279155b358ee013e6b42c19c38263228c4')) as archive:
        for name in archive.namelist():
            if not name.endswith('/') and (name.startswith('multi/') or name in ('LICENSE', 'NOTICE')):
                guide('dingtalk', name.removeprefix('multi/'), archive.read(name))

    # DwsRelease.assemble() indexes by entry bytes and the absolute guides path.
    # Publish that index here so neither assembly nor pruning touches a personal cache.
    entry = (MODULES / '@deepseek-ai/dsh-dingtalk/skills/dingtalk/SKILL.md').read_bytes()
    key = sha256(entry + b'\0' + bytes(base / 'guides')).hexdigest()[:16]
    skill = base / 'cache/dingtalk/image' / ('skill-' + key) / 'dingtalk'
    skill.mkdir(parents=True)
    (skill / 'SKILL.md').write_bytes(entry)
    (skill / 'guides').symlink_to(base / 'guides', target_is_directory=True)


if __name__ == '__main__':
    prepare()
