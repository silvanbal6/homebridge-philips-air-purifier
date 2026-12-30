# Philips Air for Homebridge

[![Latest](https://img.shields.io/npm/v/@silvanbal/homebridge-philips-air-purifier?label=latest&color=blue)](https://www.npmjs.com/package/@silvanbal/homebridge-philips-air-purifier)
[![Dev](https://img.shields.io/npm/v/@silvanbal/homebridge-philips-air-purifier/beta?label=dev&color=orange)](https://www.npmjs.com/package/@silvanbal/homebridge-philips-air-purifier?activeTab=versions)
[![Downloads](https://img.shields.io/npm/dw/@silvanbal/homebridge-philips-air-purifier?label=downloads&color=teal)](https://www.npmjs.com/package/@silvanbal/homebridge-philips-air-purifier)
[![Tests](https://img.shields.io/github/actions/workflow/status/silvanbal6/homebridge-philips-air-purifier/test.yml?branch=main&label=tests)](https://github.com/silvanbal6/homebridge-philips-air-purifier/actions/workflows/test.yml)
[![Homebridge](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fregistry.npmjs.org%2F%40silvanbal%2Fhomebridge-philips-air-purifier%2Flatest&query=%24.engines.homebridge&label=homebridge&color=purple&logo=homebridge&logoColor=white)](https://homebridge.io)
[![Node.js](https://img.shields.io/node/v/@silvanbal/homebridge-philips-air-purifier?label=node&color=brightgreen&logo=nodedotjs&logoColor=white)](https://nodejs.org)

Control Philips air purifiers from Apple Home, over your own network. No cloud
account and no Python needed.

Found a problem? [Report it here](https://github.com/silvanbal6/homebridge-philips-air-purifier/issues).
See [what changed](https://github.com/silvanbal6/homebridge-philips-air-purifier/blob/main/CHANGELOG.md) in each version.

## Supported purifiers

The plugin has commands for 40 models, including the AC2729 and AC3829. See the
[full list of models](https://github.com/silvanbal6/homebridge-philips-air-purifier/blob/main/MODELS.md) for
which ones are confirmed on a real purifier.

Some purifiers only work through the Philips cloud, or stop allowing local control after
a firmware update. This plugin cannot control those.

### Help add or test a model

You need a GitHub account. Reports are public, so read them before you post.

- **It works:** open the plugin settings, choose **Test connection** and then **Confirm
  this model**. A form opens with your model, firmware, connection and plugin version
  filled in. Nothing is sent until you post it.
- **It is missing or something does not work:** choose **Create model report** and copy
  it. It leaves out names, addresses, serial numbers and keys. Then choose **Post on
  GitHub** and paste it into the form.

## What you get in Apple Home

- **Purifier:** power, fan speed, automatic or manual mode, and child lock if
  your model reports it
- **Humidifier (AC2729, AC3829 and similar):** on or off, target humidity (40, 50, 60 or 70%), water empty or available
- **Sensors:** air quality, PM2.5, and humidity if your model measures it
- **Filters (optional):** pre-filter, HEPA, carbon and wick. Apple Home shows the one that needs attention first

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

In Apple Home on an iPhone: both purifiers, the controls and settings of one with a
humidifier, and the controls of one without:

<p>
  <img src="docs/home-overview.jpg" width="24%" alt="Two purifiers and a humidifier as tiles in Apple Home">
  <img src="docs/home-humidifier.jpg" width="24%" alt="Purifier with a humidifier set to 70%">
  <img src="docs/home-settings.jpg" width="24%" alt="Mode, fan speed, child lock and filter life in the purifier settings">
  <img src="docs/home-purifier.jpg" width="24%" alt="Purifier without a humidifier, on automatic at 20%">
</p>

These pictures were made with simulated purifiers.

## Installation

You need **Homebridge 2.6** or a newer 2.x version, and **Node.js 26** (recommended),
24 or 22 (22.20 or newer).

1. Back up Homebridge.
2. In the Homebridge UI, open **Plugins**, search for `@silvanbal/homebridge-philips-air-purifier` and install it.
3. Add your purifiers in the [plugin settings](#configuration).
4. Restart Homebridge.

Without the Homebridge UI, install it with `sudo npm install -g @silvanbal/homebridge-philips-air-purifier`.

## Configuration

Open the plugin settings and choose **Find purifiers**, or choose **Add by IP address** if
yours is not found. You can also add this to `platforms` in your Homebridge config:

```json
{
  "platform": "philipsAirPurifier",
  "name": "Philips Air",
  "timeout_seconds": 30,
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

`timeout_seconds` applies to all purifiers. It can be 1 to 60 and defaults to 30.

| Device option | Default | Description |
|---|---|---|
| `name` | required | Name of the purifier |
| `ip` | required | IPv4 address. Reserve it in your router |
| `protocol` | `http` | `http`, `coap` (encrypted) or `plain_coap` |
| `id` | none | Your own fixed label, so the address can change later |
| `sleep_speed` | `false` | Adds sleep as the lowest fan speed. Use `true` for the AC2729 and AC3829. Other listed models always include it |
| `polling` | `60` | Seconds between status reads, 10 to 3600 |
| `observe` | `true` | Live updates, for `coap` only |
| `filters` | `false` | Shows filter indicators |
| `allergic_func` | `false` | Uses allergy mode when you leave automatic mode. Only for models that have an allergy mode |

### Finding purifiers

**Find purifiers** asks every address on your home network whether it is a purifier, up
to 254 for each network. It takes about 15 seconds, only reads, and only runs when you
choose it. Switch your purifiers on first, because some answer slowly when off. Some routers or security software may report it as a network scan.

It cannot find purifiers that are not on Wi-Fi yet or are on a separate network, such as
a guest network. In Docker, Homebridge needs host networking.

### Which protocol?

**Find purifiers** fills it in. If you used homebridge-philips-air before, keep its
protocol. Otherwise add the purifier in the plugin settings and choose **Save and test**.
It only reads from the purifier. Each protocol gets 3.5 seconds, so try again if nothing is found.

### Changing an IP address

Set an `id` while the purifier still has its **old** address, then restart
Homebridge once. After that you can change `ip` and keep the accessory in Apple
Home. Do not change the `id` later.

## Troubleshooting

- **No response:** check the IP address and use **Test connection**. A purifier is
  marked offline after three failed status reads in a row.
- **Purifier stops answering:** turn off other plugins that control the same purifier. They can
  get in each other's way.
- **Slow purifier:** if your settings still say 5 seconds, set **Timeout (seconds)** to
  30. Apple Home may show an error on a slow command even though it still completes.
- **Humidifier controls are missing:** they appear after the first successful status
  read, and only on models that report a humidifier.
- **Few live updates:** some purifiers send nothing for minutes when nothing changes. After a
  minute without an update, the plugin checks the connection. If the purifier answers, the last
  readings stay. If it does not support live updates, the plugin polls instead.
- **`plain_coap` does not answer:** the purifier must already be awake. The wake-up
  sequence from homebridge-philips-air is not included.
- **Controls do nothing and the log says "not supported yet":** the plugin does not know
  the commands of your model. See [Help add or test a model](#help-add-or-test-a-model).
- **Nothing loads:** one invalid device, or a duplicate IP or `id`, stops them all.
  Check the Homebridge log.

## How it behaves

- **Humidifier:** turning it on also turns on the purifier. Turning it off
  selects purification only. The target can be 40, 50, 60 or 70%. If you set the slider
  lower or higher, it moves to 40 or 70%.
- **Fan speed:** automatic modes can use a speed the slider cannot show. It then
  keeps the last known step, or the lowest step after a restart.
- **Scenes:** Off wins over everything else that would start the purifier, and Auto
  wins over a fan speed saved in the same scene.
- **Filters:** Apple Home shows one filter for each purifier, so the plugin adds
  "Most urgent filter", the one that needs attention first. The Homebridge log says which
  one is due. Other HomeKit apps, such as Eve, can show every filter. A percentage is
  shown only when the purifier reports both the remaining and total hours.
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
  `homebridge-philips-air-purifier`. They contain counters, times and connection state, not
  keys, serial numbers or raw device data.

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
  [philips-airpurifier-coap](https://github.com/kongo09/philips-airpurifier-coap),
  [ha-philips-airpurifier](https://github.com/ruaan-deysel/ha-philips-airpurifier),
  [homebridge-philips-airplus](https://github.com/Micheledipaola/homebridge-philips-airplus) and
  [homebridge-philipsair-platform](https://www.npmjs.com/package/@atdr/homebridge-philipsair-platform)

This is an independent plugin. It is not made, approved or supported by any company named
here. Their names are only used to say what the plugin works with, and all trademarks
belong to their owners.

The changes in this fork were made with the help of AI tools.
