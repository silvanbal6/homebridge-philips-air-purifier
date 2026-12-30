# Changelog

## 4.0.2-beta.1

Test version. Not yet used with a real purifier.

- A purifier that sends no updates for a while is no longer shown as unavailable. The plugin now checks after a minute
  whether it still answers, and keeps the last readings if it does.

## 4.0.1

- The plugin is now called `@silvanbal/homebridge-philips-air-purifier` on npm, because npm finds the old name too similar to
  another plugin. If you installed an earlier version, remove that one first. Your settings and purifiers stay.

## 4.0.0

First stable version, used with a real AC2729 and AC3829 over encrypted CoAP. For everything that is new since the
original homebridge-philips-air, see 4.0.0-beta.1 and 4.0.0-beta.2 below.

- You can install the plugin from the Homebridge UI.
- **Find purifiers** now says that it leaves out purifiers that are already in your list.

## 4.0.0-beta.2

Checked in Apple Home and Eve on an iPhone, still with simulated purifiers only.

### New

- **Most urgent filter.** Apple Home shows only one filter for each purifier. With filter indicators on, that is now the
  one that needs attention first. The Homebridge log says which one is due.
- Every filter has its own name in other HomeKit apps, such as Eve. They were all called "Filter Maintenance".
- Apple Home screenshots in the README.

### Fixed

- The target humidity bar no longer runs outside its slider in Apple Home. The slider now goes from 0 to 100%. The
  purifier still gets 40, 50, 60 or 70%, so a lower or higher setting moves to 40 or 70%.

After updating, close Apple Home and open it again if the filter is missing.

## 4.0.0-beta.1

First release of this fork. Tested with simulated purifiers only.
Changes since the original homebridge-philips-air 3.5.2:

### New

- **Separate plugin.** It has its own name, settings and accessories, so it can run next to the original.
- **No Python needed.** The plugin talks to your purifiers directly over HTTP, encrypted CoAP or plain CoAP.
- **40 models** have their own commands. Other newer models show their readings only. See [MODELS.md](https://github.com/silvanbal6/homebridge-philips-air-purifier/blob/main/MODELS.md).
- **New settings page** that also works in dark mode and on a phone, and checks what you enter.
- **Find purifiers** looks for purifiers on your network, so you do not need to know the IP address.
- **Test connection** finds the right protocol and shows the readings.
- **Confirm this model** and **Create model report** help to confirm or add a model. Nothing is sent until you post it on GitHub yourself.
- **Live updates** over encrypted CoAP, with polling as a fallback.
- **Connection statistics** for each purifier.
- **Fixed ID**, so a purifier can change its IP address and stay in Apple Home.
- Serial number and hardware version in Apple Home, when the purifier reports them.

### Changed

- Requires Homebridge 2.6 or newer 2.x, and Node.js 22, 24 or 26.
- Humidity, humidifier and child lock controls appear by themselves, and only if the purifier reports them.
- Air quality is based on PM2.5, with the Philips allergen index as a fallback.
- The humidity target uses real percentages: 40, 50, 60 or 70%.
- Turning on the humidifier also turns on the purifier.
- An empty water tank shows as idle and no longer switches the purifier to purification only.
- Filter indicators are optional, and appear only for filters the purifier reports.
- Sleep uses mode `S` instead of `M` on the AC2729 and AC3829.
- Most models always include sleep as the lowest fan speed. On the AC2729 and AC3829 it is optional.
- The fan speed is always a whole percentage. The highest speed can show just below 100%.
- Polling can be as short as 10 seconds. It was at least 60.
- The plugin waits up to 30 seconds for an answer, because some purifiers answer slowly.

### More reliable

- Lost CoAP requests are sent again.
- A purifier goes offline only after three failed status reads in a row, and recovers by itself.
- When a purifier is offline, Apple Home no longer shows placeholder values.
- All controls set by one scene are combined, so a saved fan speed does not cancel Auto or turn the purifier off.
- Fan speed follows the purifier and stays readable in sleep and automatic modes.
- If one purifier cannot start, this is logged and the others keep working.

### Safer

- Device addresses, settings and purifier responses are checked before use.
- Limits on response size, waiting commands and connection checks.
- Statistics files contain no keys, serial numbers or raw device data.

### Removed

- Temperature sensor, light controls and sensor log files.
- The Python setup and the old Python-based client.
