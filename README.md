# Teleprompter

A single-file, voice-following teleprompter for recording short videos.

Live: https://timothy192001.github.io/teleprompter/

## Use

Open the HTTPS site, allow the camera, and tap **Start** to follow your voice. Open **Controls** to paste a script, load a .txt or .md file, change the font size, switch scrolling modes, mirror the text or camera, or turn the camera off.

The app is one file, `index.html`, with no external dependencies. Scripts and settings are saved only in the browser's local storage. You can copy the file to another device; camera and microphone access require HTTPS or localhost.

If a Markdown file contains a **Teleprompter text** section, loading it uses only that section.

### Keyboard

- **Space**: pause or resume
- **Left / Right**: move one word
- **Up / Down**: move one line
- **Home**: restart
- **Escape**: close the controls panel

## Browser support

- Chrome on desktop and Android supports speech recognition. It normally uses an online speech service. The app uses on-device recognition when the browser reports that it is available.
- Safari on iOS supports speech recognition, usually with an internet connection. Continuous listening may stop more often.
- Firefox does not support the Web Speech recognition API in standard builds.
- Tesla's browser may not provide speech recognition or camera access.

Without speech recognition, use **Tap / scroll** or **Autoscroll**. If camera access is denied, the script still works.

Use the teleprompter only while the car is parked.

## Tests

Requires Node.js 22 or newer. No packages are needed.

```sh
node --test test.js
CHROME_PATH=/usr/bin/google-chrome node browser-test.js
```

The browser test uses Chrome's fake camera and simulated speech recognition events. Set `SCREENSHOT_DIR` to save screenshots.
