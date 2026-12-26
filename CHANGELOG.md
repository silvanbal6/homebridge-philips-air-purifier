# Changelog

## 4.0.0-beta.11

First release of this fork. Tested with simulated purifiers only.

- Marked the project as an unofficial fork. The plugin code is the same as in beta 10.

## 4.0.0-beta.10

Not released separately. Changes since beta 9:

- CoAP requests are sent again when a packet is lost.
- A purifier goes offline only after three failed status reads in a row. Failed or
  refused commands no longer mark it offline.
- Fan speed no longer gives an error in sleep and automatic modes.
- The sleep step sends mode `S` instead of `M`, following the Home Assistant
  integration for the AC2729 and AC3829. Not yet tested on a real purifier.
- Commands can use all of `timeout_seconds`.
- Humidity values from version 3 scenes work again. The slider now runs from 0 to 100.
- A fan speed saved in a scene no longer cancels Auto or turns the purifier off.
