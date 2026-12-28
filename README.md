# dsh-edge-tts

Microsoft Edge voices for DeepSeek Harness read aloud. No API key needed.

It plugs into the official Read aloud plugin, so its Read aloud button and player stay the same.

## Install

Open **Plugins** > **Add plugin** and enter the repository address, or the path of a local clone. Refresh the page if the settings form is missing.

Requires DeepSeek Harness `^0.4.0-rc.1`.

## Settings

Open **Plugins** > **Edge voices for read aloud** > **Settings**. The settings are `voice`, `rate`, `pitch`, and `volume`.

If a voice you want is missing, add its Edge voice name to the `voices` list of the `text-to-speech-edge` row in your profile's `cordis.patch.yml`.

## Notes

Spoken text goes to Microsoft's Edge read-aloud service. It is not a public API and may stop working at any time.

The plugin replaces the DeepSeek speech provider. Disable the bundle to switch back.

## Credits

Protocol code follows [rany2/edge-tts](https://github.com/rany2/edge-tts). License: LGPL-3.0-only, see [LICENSE](LICENSE).
