# Philips Air for Homebridge

[![Release](https://img.shields.io/static/v1?label=release&message=4.0.0-beta.3&color=orange)](https://github.com/silvanbal6/philips-air/releases)
[![Homebridge](https://img.shields.io/static/v1?label=homebridge&message=2.6%2B&color=purple&logo=homebridge&logoColor=white)](https://homebridge.io)
[![Node.js](https://img.shields.io/static/v1?label=node&message=22%20%7C%2024%20%7C%2026&color=brightgreen&logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![License](https://img.shields.io/static/v1?label=license&message=MIT&color=blue)](LICENSE)

Control Philips air purifiers from Apple Home, over your own network. No cloud
account and no Python needed.

> **This plugin is in beta** and has not been tested on a real purifier yet.

This is an independent, largely rewritten version of
[homebridge-philips-air](https://github.com/NikDevx/homebridge-philips-air) by Nik_Dev
and David Maher. It is not affiliated with them or with Philips. Found a problem?
[Report it here](https://github.com/silvanbal6/philips-air/issues), not to the original
project.

## Supported purifiers

"Tested" means that someone used this plugin with a real purifier. The commands for
models that are not tested come from other open source projects.

| Model | Fan speeds | Real purifier |
|---|---|---|
| AC2729 | 4, plus sleep | Not tested |
| AC3829 | 4, plus sleep | Not tested |
| AC0850 | Sleep, turbo | Not tested |
| AC0950, AC0951 | Sleep, medium, turbo | Not tested |
| AC1715 | Sleep, 1, 2, turbo | Not tested |
| AC2210, AC2220, AC2221 | Sleep, 1 to 5, turbo | Not tested |
| AC3210, AC3220, AC3221 | Sleep, 1 to 5, turbo | Not tested |
| AC3420, AC3421 | Sleep, medium, turbo | Not tested |
| AC3737 | Sleep, 1, 2, turbo | Not tested |
| AC4220, AC4221 | Sleep, 1 to 5 | Not tested |
| Other older models | 4, plus sleep | May work if they use the same commands as the AC2729 |
| Other newer models | None | Readings only, no controls |

All models from the AC0850 down to the AC4221 use the `coap` protocol. Some purifiers
only work through the Philips cloud, or stop allowing local control after a firmware
update. This plugin cannot control those.

The AC3420, AC3421 and AC3737 can humidify, but only their humidity reading is shown.
Their humidifier commands are not confirmed yet.

### Help add or test a model

1. Add your purifier, restart Homebridge and open the plugin settings.
2. Choose **Create model report**. It leaves out names, addresses, serial numbers and
   keys, and nothing is sent.
3. Read the report, then post it in a [new issue](https://github.com/silvanbal6/philips-air/issues).
   Say what works and what does not.

## What you get in Apple Home

- **Purifier:** power, fan speed, automatic or manual mode, and child lock if
  your model reports it
- **Humidifier (AC2729, AC3829 and similar):** on or off, target humidity (40, 50, 60 or 70%), water empty or available
- **Sensors:** air quality, PM2.5, and humidity if your model measures it
- **Filters (optional):** pre-filter, HEPA, carbon and wick replacement indicators

The plugin's settings page can also find purifiers on your network, test the connection,
show connection statistics and create a model report.

## Screenshots

The settings page, in light and dark mode:

<p>
  <img src="docs/settings-light.png" width="49%" alt="Settings page in light mode">
  <img src="docs/settings-dark.png" width="49%" alt="Settings page in dark mode">
</p>

**Find purifiers** looks for purifiers on your network:

<img src="docs/find.png" width="60%" alt="Two purifiers found on the network, each with an Add button">

The purifiers in Homebridge:

![Two purifiers with their sensors and humidifier in Homebridge](docs/accessories.png)

These pictures were made with simulated purifiers.

## Installation

You need **Homebridge 2.6** or a newer 2.x version, and **Node.js 26** (recommended),
24 or 22 (22.20 or newer).

1. Back up Homebridge.
2. Download the `.tgz` file from the [latest release](https://github.com/silvanbal6/philips-air/releases).
3. Copy the file to the machine that runs Homebridge, then install it. Use the real
   path to the file.

   With the Raspberry Pi image, the Debian/Ubuntu package or Docker, use the terminal
   in the Homebridge UI. In Docker, the folder is usually `/homebridge` instead:

   ```sh
   cd /var/lib/homebridge
   npm install /path/to/homebridge-philips-air-new-4.0.0-beta.3.tgz
   ```

   If you installed Homebridge yourself with `npm install -g`:

   ```sh
   sudo npm install -g /path/to/homebridge-philips-air-new-4.0.0-beta.3.tgz
   ```

4. Restart Homebridge.

New versions are not offered in the Homebridge UI. Install them from the releases page.

### Moving from the original plugin

The fork is a separate plugin, `homebridge-philips-air-new`, with its own settings
and accessories. You can keep the original installed and move one purifier at a time:

1. Install the fork and restart Homebridge. The original keeps working.
2. Remove one purifier from the original plugin's settings.
3. Add it to the fork with the same IP address and protocol, then restart Homebridge.
4. In Apple Home, put the new accessory in its room and add it to your scenes and
   automations. The old one disappears by itself.
5. When everything works, repeat for the next purifier and then uninstall the original.

Do not set up the same purifier in both plugins at once, because they can interrupt
each other. To go back, move the purifier to the original plugin's settings again.

What is different:

- Humidity and humidifier controls appear by themselves if the purifier has them.
- There are no temperature, light or sensor log options.
- Filter indicators need `"filters": true` and appear once the purifier reports them.

## Configuration

Open the plugin settings and choose **Find purifiers**, or choose **Add by IP address** if
yours is not found. You can also add this to `platforms` in your Homebridge config:

```json
{
  "platform": "philipsAirNew",
  "name": "Philips Air",
  "timeout_seconds": 5,
  "devices": [
    {
      "name": "Bedroom Air",
      "id": "bedroom",
      "ip": "192.168.1.55",
      "protocol": "coap",
      "sleep_speed": true
    }
  ]
}
```

`timeout_seconds` applies to all purifiers. It can be 1 to 60 and defaults to 5.

| Device option | Default | Description |
|---|---|---|
| `name` | required | Name of the purifier |
| `ip` | required | IPv4 address. Reserve it in your router |
| `protocol` | `http` | `http`, `coap` (encrypted) or `plain_coap` |
| `id` | none | Your own fixed label, so the address can change later |
| `sleep_speed` | `false` | Adds sleep as the lowest fan speed. Use `true` for the AC2729 and AC3829. Newer models always include it |
| `polling` | `60` | Seconds between status reads, 10 to 3600 |
| `observe` | `true` | Live updates, for `coap` only |
| `filters` | `false` | Shows filter replacement indicators |
| `allergic_func` | `false` | Uses allergy mode when you leave automatic mode. Not used by newer models |

### Finding purifiers

**Find purifiers** asks every address on your home network whether it is a purifier, up
to 254 for each network. It takes about 15 seconds, only reads, and only runs when you
choose it. Some routers or security software may report it as a network scan.

It cannot find purifiers that are not on Wi-Fi yet or are on a separate network, such as
a guest network. In Docker, Homebridge needs host networking.

### Which protocol?

**Find purifiers** fills it in. If the original plugin already works, keep its protocol. Otherwise add
the purifier in the plugin settings and choose **Save and test**. It only reads
from the purifier. Each protocol gets 3.5 seconds, so try again if nothing is found.

### Changing an IP address

Set an `id` while the purifier still has its **old** address, then restart
Homebridge once. After that you can change `ip` and keep the accessory in Apple
Home. Do not change the `id` later.

## Troubleshooting

- **No response:** check the IP address and use **Test connection**. A purifier is
  marked offline after three failed status reads in a row.
- **Slow purifier:** raise `timeout_seconds`. Apple Home may show an error on a slow
  command even though it still completes.
- **Humidifier controls are missing:** they appear after the first successful status
  read, and only on models that report a humidifier.
- **No live updates:** without an update within the polling interval, the plugin
  polls for five minutes and then tries live updates again.
- **`plain_coap` does not answer:** the purifier must already be awake. The wake-up
  sequence from the original plugin is not included.
- **Controls do nothing and the log says "not supported yet":** the plugin does not know
  the commands of your model. See [Help add or test a model](#help-add-or-test-a-model).
- **Nothing loads:** one invalid device, or a duplicate IP or `id`, stops them all.
  Check the Homebridge log.

## How it behaves

- **Humidifier:** turning it on also turns on the purifier. Turning it off
  selects purification only. The target can be 40, 50, 60 or 70%.
- **Fan speed:** automatic modes can use a speed the slider cannot show. It then
  keeps the last known step, or the lowest step after a restart.
- **Scenes:** Off wins over everything else that would start the purifier, and Auto
  wins over a fan speed saved in the same scene.
- **Filters:** a percentage is shown only when the purifier reports both the
  remaining and total hours. Apple Home may hide these indicators.
- **Lost requests:** CoAP requests are sent again after 1, 3, 7 and 15 seconds,
  within `timeout_seconds`.

### Air quality

The rating uses PM2.5. If that is missing or invalid, it uses the Philips allergen
index (IAI), so it can differ from the light on the AC3829.

| PM2.5 in µg/m³ | Allergen index | Philips rating | Apple Home |
|---|---|---|---|
| Up to 12 | 1–3 | Good | Good |
| Above 12 to 35 | 4–6 | Fair | Fair |
| Above 35 to 55 | 7–9 | Poor | Inferior |
| Above 55 | 10–12 | Very poor | Poor |

## Privacy and security

- Use this on a trusted network, and keep the Homebridge UI private.
- Prefer `coap` over `plain_coap` if your purifier supports it, because
  `plain_coap` is not encrypted. `http` uses Philips' own payload encryption
  without HTTPS.
- Connection statistics are saved every five minutes, and right away after a failed
  command or connection change, so "Last update" can lag behind.
- Connection statistics are stored in the Homebridge storage folder under
  `homebridge-philips-air-new`. They contain counters, times and connection state, not
  keys, serial numbers or raw device data.

## Development

```sh
npm ci
npm test
npm pack
```

Use Node.js 22, 24 or 26. The tests use simulated purifiers and need UDP port 5683 free on
your computer. See [CHANGELOG.md](https://github.com/silvanbal6/philips-air/blob/main/CHANGELOG.md)
for what changed in each version.

## Credits and license

Copyright (c) 2026 silvanbal6. Licensed under the [MIT License](LICENSE).

This project is a modified version of homebridge-philips-air. Portions from that project
are Copyright (c) 2020, David Maher | Nik_Dev and licensed under the BSD 2-Clause License.
The [LICENSE](LICENSE) file contains the full terms, including those for other code this
project is based on.

- Original plugin: [homebridge-philips-air](https://github.com/NikDevx/homebridge-philips-air).
  To support its author, use the donation links there.
- HTTP protocol: philips-air by David Maher, with code based on
  [py-air-control](https://github.com/rgerganov/py-air-control) by Radoslav Gerganov, MIT
- Encrypted CoAP protocol: [aioairctrl](https://pypi.org/project/aioairctrl/) and its port
  [air-coap](https://github.com/hazzik/air-coap), MIT
- Reference for modes and field names:
  [philips-airpurifier-coap](https://github.com/kongo09/philips-airpurifier-coap) and
  [homebridge-philipsair-platform](https://www.npmjs.com/package/@atdr/homebridge-philipsair-platform)

The changes in this fork were made with the help of AI tools.
