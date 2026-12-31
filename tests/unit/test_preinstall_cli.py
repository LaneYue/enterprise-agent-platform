import gzip
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import runpy
import tarfile
import unittest


read_guides = runpy.run_path(str(Path(__file__).parents[2] / 'infra/docker/preinstall-cli.py'))['read_guides']
files = {'LICENSE': b'license', 'skills/tmeet-skill/SKILL.md': b'guide'}
digest = sha256(b'LICENSE\x007\x00licenseskills/tmeet-skill/SKILL.md\x005\x00guide').hexdigest()


def archive(extra=(), level=1):
    data = BytesIO()
    with tarfile.open(fileobj=data, mode='w') as tar:
        for name, content in [*files.items(), ('skills/tmeet-skill/scripts/agent_init.py', b'skip'), *extra]:
            entry = tarfile.TarInfo('repo/' + name)
            if content is None:
                entry.type = tarfile.SYMTYPE
            else:
                entry.size = len(content)
            tar.addfile(entry, BytesIO(content or b''))
    return BytesIO(gzip.compress(data.getvalue(), compresslevel=level))


class GuideTest(unittest.TestCase):
    def test_recompression_and_excluded_script(self):
        for level in (1, 9):
            self.assertEqual(read_guides(archive(level=level), digest, 'skills/tmeet-skill/', 12), files)

    def test_invalid_content_or_archive(self):
        for checksum, size in [('0' * 64, 12), (digest, 11), (digest, 13)]:
            with self.assertRaises(ValueError):
                read_guides(archive(), checksum, 'skills/tmeet-skill/', size)
        for entry in [('LICENSE', b''), ('skills/tmeet-skill/link', None), ('../outside', b'')]:
            with self.assertRaises(ValueError):
                read_guides(archive([entry]), digest, 'skills/tmeet-skill/', 12)


if __name__ == '__main__':
    unittest.main()
