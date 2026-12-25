# Potato Meet

Potato Meet is a Chrome extension that overlays animated potatoes on other participants' faces in Google Meet. Video frames and face estimates are processed in your browser and are not persistently stored by the extension.

<img src="docs/images/potato-meet-popup.png" alt="Potato Meet popup" width="28%"> <img src="docs/images/potato-meet-browser.png" alt="Sprout in a simulated Google Meet call" width="70%">

## Features

- Shows potatoes only on confirmed camera faces, excluding your own video and screen shares
- Offers four styles: Sprout, Classic, Sweet and Purple
- Adds optional frameless sunglasses as a separate layer
- Follows head movement and varies the mouth shape as people talk or smile. All four styles blink, and Sprout’s leaves sway when a head tilts
- Detects up to 4 faces per camera across up to 8 visible remote camera tiles
- Automatically adjusts processing load based on the number of participants
- Lets you preview motion and switch styles without joining a call or accessing a camera

## Use in Chrome

Potato Meet requires Node.js 20 or later and Chrome 120 or later.

```bash
npm ci
npm run build
```

On the first build, the project downloads the face-detection model from MediaPipe's official distribution source and verifies its SHA-256 checksum.

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode**.
3. Select **Load unpacked**.
4. Choose the `dist` folder in this repository.
5. Open Google Meet and turn on **Show potatoes** in the Potato Meet popup.

Potato Meet starts **off** in every new Meet tab. With the effect on, the popup shows the number of potatoes on screen, the number of visible video candidates, and the processing mode. Only your own view changes.

**Try it before a call.** Open the extension in any tab. Move your pointer across the field or press **Try motion** to see the character react. Choose a potato or switch on **Sunglasses**. Your style follows you to the next call. Version 0.4.0 uses Sprout when no style has been saved.

## Updating and troubleshooting

After rebuilding, reload Potato Meet in `chrome://extensions`, then open its popup on the Meet tab. Version 0.3.4 reconnects tabs missing the content script and lets you turn **Show potatoes** on without leaving the call. If site access is denied or an older context persists, reload the Meet tab. For a store installation, the new version must first be published and installed; rebuilding this repository does not update it.

Version 0.3.3 starts face tracking in an extension-owned frame and worker so that the Meet page's WebAssembly restrictions do not prevent initialization. The popup reports initialization, missing participant videos, and startup errors. The extension still excludes your own video.

Version 0.3.5 defers face-tracker initialization until a visible participant video appears, avoids hidden-tab and unrelated text-change scans, and reuses the participant processing order until layout or membership changes. Detection resolution, timing, participant limits, and image assets remain the same. The unused nosimd WASM pair is no longer packaged; the runtime already explicitly selected the SIMD pair.

Version 0.3.6 supports multiple faces in one camera tile. Frames from different cameras are detected independently, with expression smoothing maintained per face. Face retention accounts for the measured detection interval so slower processing does not reset tracking before the next turn. The existing limit of 8 camera tiles remains unchanged. Local changes must be loaded by reloading the extension and refreshing the Meet tab after the call.

## Development and testing

| Command | Purpose |
|---|---|
| `npm run check` | Run type checking, unit tests, and the production build |
| `npm run test:browser` | Run extension tests in headless Chromium with an isolated temporary profile |
| `npm run model` | Download and verify the face-detection model |
| `npm run assets -- <image-path>` | Extract Classic, Sweet and Purple from three equal columns of a transparent image, left to right |

Install the full Chromium build with `npx playwright install chromium` for extension tests.

Head direction, mouth movement, and long-running behavior are verified manually in a real Google Meet call. The browser tests cover both an unrestricted page and a page CSP that forbids WebAssembly. They use synthetic portraits to exercise the actual face model and check the drawn expressions. A quick blink can fall between detections, especially with several cameras active. Test screenshots are written to `test-results`, leaving published screenshots unchanged.

## Project structure

```text
├── docs/       Specifications, asset information, and screenshots
├── licenses/   Third-party licenses
├── public/     Images and model files copied into the extension
├── scripts/    Build and asset-preparation scripts
├── src/        Extension source code
└── tests/      Unit and browser tests
```

- [Current specification](docs/spec.md)
- [Image assets](docs/assets.md)
- [Third-party software](docs/third-party.md)
- [Chrome Web Store listing text](docs/chrome-web-store-listing.md)
- [Privacy policy draft](docs/privacy-policy.md)
- [Publishing checklist](docs/publishing-checklist.md)
- [MediaPipe distribution and privacy review](docs/mediapipe-distribution-review.md)

Do not publish until the MediaPipe review is resolved and the operator, contact, support, and public privacy-policy URL placeholders are replaced with confirmed values.

## Privacy

- Chrome permissions are `storage` for preferences and `scripting` to reconnect an existing Meet tab. Host access is limited to `https://meet.google.com/*`.
- The extension runs only on `https://meet.google.com/*`.
- It does not request microphone, camera, recording, or browsing-history permissions.
- It does not use a CDN, analytics service, or remote logging.
- It does not persistently store video, face images, face landmarks, participant names, or meeting URLs.

## License

This repository does not currently include an open-source license. Public access to the source code does not grant permission to reuse or redistribute it.

The `dist` folder and face-detection model are not committed to Git. Before creating a distribution package, review the conditions documented in [Third-party software](docs/third-party.md).
