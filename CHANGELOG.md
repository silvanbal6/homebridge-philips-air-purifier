# Changelog

## 4.0.0-beta.1

First release of this fork. Tested with simulated purifiers only.
Changes since the original 3.5.2:

### Changed

- Runs on Node.js 26 and Homebridge 2.6 or newer 2.x. Python is no longer needed.
- Humidity and humidifier controls are always on. Filter indicators are optional.
- Air quality uses PM2.5, with the allergen index as a fallback.
- The sleep step sends mode `S` instead of `M`, following the Home Assistant
  integration for the AC2729 and AC3829. Not yet tested on a real purifier.
- The humidity target uses real percentages. Scenes with the old values still work.

### Added

- Live updates over encrypted CoAP.
- Connection test, protocol detection and statistics on the settings page.
- A stable `id`, so a purifier can change its IP address.

### Improved

- A purifier goes offline only after three failed status reads in a row.
- Fan speed stays readable in sleep and automatic modes.
- A fan speed saved in a scene does not cancel Auto or turn the purifier off.

### Removed

- Temperature, light controls and sensor log files.
