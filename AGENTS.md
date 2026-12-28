# Rules for AI tools

A Homebridge plugin for Philips air purifiers, in TypeScript.

## Commands

- `npm ci`, then `npm test` to build and test. The tests need UDP port 5683 free.
- Support Node.js 22, 24 and 26.

## Releases

- A new version number in `package.json` on `main` is published on GitHub right away. Change it only when the owner asks for a release.
- Use the same version in `package.json`, `package-lock.json` and `README.md`, and list the changes in `CHANGELOG.md`.
- Publish to npm or make the repository public only when the owner asks for it.

## Do not add

- Light controls or a temperature sensor.
- Python, or packages the plugin can do without.
- The standard Homebridge settings form. Keep the custom page in `homebridge-ui`.

## Models

- Add commands only from a known source or a model report. Never guess them.
- List each model in `MODELS.md`. Set Confirmed to Yes only after someone used it with a real purifier.

## Privacy

- No keys, serial numbers, network details or email addresses in the code, tests, reports or commits.

## Texts

- Keep the settings page, README and change list short and plain.
