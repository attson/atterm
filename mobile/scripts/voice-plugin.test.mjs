import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function source(relativePath) {
  return readFile(path.join(root, relativePath), 'utf8')
}

test('AttermVoice is a Capacitor 8 bridged plugin with local-only recognition', async () => {
  const swift = await source('ios/App/App/Plugins/AttermVoice/AttermVoicePlugin.swift')

  assert.match(swift, /class AttermVoicePlugin:\s*CAPPlugin,\s*CAPBridgedPlugin/)
  assert.match(swift, /jsName\s*=\s*"AttermVoice"/)
  for (const method of ['capabilities', 'startRecognition', 'stopRecognition', 'cancelRecognition', 'speak', 'stopSpeaking']) {
    assert.match(swift, new RegExp(`CAPPluginMethod\\(name: "${method}"`))
  }
  assert.match(swift, /requiresOnDeviceRecognition\s*=\s*true/)
  assert.doesNotMatch(swift, /http|URLSession|upload/i)
})

test('AttermVoice is registered, permission-described, and in the App target', async () => {
  const [controller, plist, project] = await Promise.all([
    source('ios/App/App/MainViewController.swift'),
    source('ios/App/App/Info.plist'),
    source('ios/App/App.xcodeproj/project.pbxproj'),
  ])

  assert.match(controller, /registerPluginInstance\(AttermVoicePlugin\(\)\)/)
  assert.match(plist, /<key>NSSpeechRecognitionUsageDescription<\/key>/)
  assert.match(plist, /<key>NSMicrophoneUsageDescription<\/key>/)
  assert.doesNotMatch(plist, /<key>UIBackgroundModes<\/key>/)
  assert.match(project, /AttermVoicePlugin\.swift in Sources/)
  assert.match(project, /path = AttermVoice;/)
})
