# Teleprompter

A single-file, voice-following teleprompter for recording short videos.

Live: https://timothy192001.github.io/teleprompter/

## Use

Open the HTTPS site, allow the camera, and tap **Start** to follow your voice. Open **Controls** to paste a script, load a .txt or .md file, change the font size, switch scrolling modes, mirror the text or camera, or turn the camera off.

The app is one file, `index.html`, with no external dependencies. Scripts and settings are saved only in the browser's local storage. You can copy the file to another device; camera and microphone access require HTTPS or localhost.

If a Markdown file contains a **Teleprompter text** section, loading it uses only that section.

## Script library

Tap **Scripts** to see the scripts published with the app, newest first, and tap one to load it (it resets to the top). The list comes from `scripts/index.json`, and each script is a plain `.txt` file in `scripts/` holding only the words to read. On first open, before you pick a script, the newest library script is shown. A `?s=<id>` link opens one script directly, for example `https://timothy192001.github.io/teleprompter/?s=hypothetical-clinton-rambler`. If you paste or save your own script, it stays until you pick a library script. If the library can't be loaded (offline), your saved script is shown.

To publish a new script from the assistant's computer:

```sh
/workspace/teleprompter-tools/add_script.sh "Script title" /path/to/script.txt
```

It copies the file into `scripts/`, adds it to the top of `index.json`, commits, pushes, waits for GitHub Pages, and prints the `?s=` link.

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
CHROME_PATH=/usr/bin/google-chrome node library-test.js
```

The browser test uses Chrome's fake camera and simulated speech recognition events. Set `SCREENSHOT_DIR` to save screenshots.
