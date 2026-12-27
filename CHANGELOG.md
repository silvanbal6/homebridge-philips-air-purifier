# Changelog

## 4.0.0-beta.6

- **Confirm this model** appears after **Test connection**, to report that your purifier works. It opens a filled-in form on GitHub, and nothing is sent until you post it.
- **Test connection** now also shows the model of purifiers that use HTTP.
- The list of models is now in its own file, with badges in the README.

## 4.0.0-beta.5

- The plugin now waits 30 seconds for an answer instead of 5, because some purifiers answer slowly. If your settings still say 5, change **Timeout (seconds)** to 30.

## 4.0.0-beta.4

More older purifiers. Tested with simulated purifiers only.

- The right commands for the AC0650, AC0651, AC1214, AC2889, AC2936, AC2939, AC2958, AC2959, AC3033, AC3036, AC3039, AC3055, AC3059, AC3259, AC3836, AC3854, AC3858, AC4236, AC4550, AC4558, AC5659, AC5660 and AMF765.
- These models always include sleep as the lowest fan speed. Check scenes and automations that set a fan speed.

## 4.0.0-beta.3

Support for newer purifiers. Tested with simulated purifiers only.

### New

- **Find purifiers** in the plugin settings looks for purifiers on your network, so you do not need to know the IP address.
- Controls for the AC0850, AC0950, AC0951, AC1715, AC2210, AC2220, AC2221, AC3210, AC3220, AC3221, AC3420, AC3421, AC3737, AC4220 and AC4221.
- Other newer models show their readings. Their controls stay off, because the commands are not known.
- **Create model report** in the plugin settings, to help add or test a model. It leaves out names, addresses, serial numbers and keys.
- Works with Node.js 22 and 24 as well as 26.

### Changed

- New settings page: simpler, works in dark mode and on a phone, and checks what you enter.
- **Test connection** now also finds the right protocol.
- The fan speed is always a whole percentage. The highest speed can show just below 100%.
- Encrypted CoAP now uses the plugin's own code instead of the air-coap package.
- The child lock appears only if the purifier reports it.
- If one purifier cannot start, this is logged and the others keep working.
- Commands no longer save the connection statistics each time, to spare SD cards.
- A fan speed between two steps now uses the nearest one instead of the next higher one.
- The fork's own code is now under the MIT license. The original license texts are included.

## 4.0.0-beta.2

Fixes from a full code review. Tested with simulated purifiers only.

### Fixed

- Losing the network could crash Homebridge when a purifier used plain CoAP.
- A target humidity of 75% selected 60%. The slider now runs from 40 to 70%.
- A scene that turns the purifier off no longer sends a fan speed afterwards.
- One lost packet no longer stops live updates for five minutes.
- Over HTTP, the first command after the purifier restarts now works.
- Filter indicators appear only for filters the purifier reports.
- Humidity, humidifier and filter controls go when you replace a purifier with a model that does not have them.
- With invalid settings, controls show an error instead of pretending to work.
- Accessories are removed when the last purifier is deleted from the settings.

### Changed

- All controls set by one scene are combined before anything is sent.
- Connection statistics are saved less often, to spare SD cards.
- Setting the target humidity to 0 no longer turns the humidifier off. Use its power button.

## 4.0.0-beta.1

First release of this fork. Tested with simulated purifiers only.
Changes since the original homebridge-philips-air 3.5.2:

### New

- **Separate plugin.** It has its own name, settings and accessories, so it can run next to the original.
- **No Python needed.** The plugin talks to your purifiers directly over HTTP, encrypted CoAP or plain CoAP.
- **Live updates** over encrypted CoAP, with polling as a fallback.
- **New settings page** that tests the connection, detects the protocol and shows connection statistics.
- **Stable device ID**, so a purifier can change its IP address and stay in Apple Home.
- Serial number and hardware version in Apple Home, when the purifier reports them.
- Sensors show when a reading is missing or invalid.

### Changed

- Requires Node.js 26 and Homebridge 2.6 or newer 2.x.
- Humidity and humidifier controls appear by themselves, and only if the purifier reports them.
- Air quality is based on PM2.5, with the Philips allergen index as a fallback.
- The humidity target uses real percentages: 40, 50, 60 or 70%.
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
