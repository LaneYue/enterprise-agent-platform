import { join } from 'node:path'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { project, template } from './runtime.mjs'

// The standalone container reapplies personal-presets.yml at launch.
export function managedPresets() {
  const presets = loadOverlayPatches('dsh', join(project, 'infra/docker/personal-presets.yml'))
  presets.find(row => row.id === 'permission').config.defaultPreset = 'workspace-write'
  const display = loadOverlayPatches('dsh', join(template, 'patches/office-native.yml'))
  return [...presets, display.find(row => row.id === 'ui-chat')]
}

if (import.meta.main) process.stdout.write(stringifyEntryYaml(managedPresets()))
