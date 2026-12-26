# Changelog

## 4.0.0-beta.3

Tested with simulated purifiers only.

- The fork is now a separate plugin, `homebridge-philips-air-new`, with the platform
  name `philipsAirNew`. It can run next to the original plugin.
- It no longer takes over settings and accessories from the original plugin or from
  beta 1 and 2. Purifiers have to be added again.

## 4.0.0-beta.2

Tested with simulated purifiers only.

- Humidity and humidifier controls appear only if the purifier reports them. Models
  without a humidifier no longer get controls that do not respond.
- Leftover controls on those models are removed after three status reads with the
  power on. Controls that have worked before are kept.

## 4.0.0-beta.1

First release of this fork. Tested with simulated purifiers only.
Changes since the original 3.5.2:

### New

- **No Python needed.** The plugin talks to your purifiers directly over HTTP, encrypted CoAP or plain CoAP.
- **Live updates** over encrypted CoAP, with polling as a fallback.
- **New settings page** that tests the connection, detects the protocol and shows connection statistics.
- **Stable device ID**, so a purifier can change its IP address and stay in Apple Home.
- Serial number and hardware version in Apple Home, when the purifier reports them.
- Sensors show when a reading is missing or invalid.

### Changed

- Requires Node.js 26 and Homebridge 2.6 or newer 2.x.
- Air quality is based on PM2.5, with the Philips allergen index as a fallback.
- Humidity and humidifier controls are always on.
- The humidity target uses real percentages: 40, 50, 60 or 70%. Scenes with the old values still work.
- Turning on the humidifier also turns on the purifier.
- An empty water tank shows as idle and no longer switches the purifier to purification only.
- Filter indicators are optional. They show a percentage only when the purifier reports enough data.
- Sleep uses mode `S` instead of `M`. Not yet tested on a real purifier.
- Polling can be as short as 10 seconds. It was at least 60.

### More reliable

- Lost CoAP requests are sent again.
- A purifier goes offline only after three failed status reads in a row, and recovers by itself.
- When a purifier is offline, Apple Home no longer shows placeholder values.
- Quick changes to fan speed or humidity are combined into one command.
- Fan speed follows the purifier and stays readable in sleep and automatic modes.
- A fan speed saved in a scene does not cancel Auto or turn the purifier off.

### Safer

- Device addresses, settings and purifier responses are checked before use.
- Limits on response size, waiting commands and connection checks.
- Statistics files contain no keys, serial numbers or raw device data.

### Removed

- Temperature sensor, light controls and sensor log files.
- The Python setup and the old Python-based client.
