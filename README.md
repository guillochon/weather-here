# Rain here

**<https://guillochon.github.io/rain-here/>**

A page that shows the rain expected at one place, hour by hour and as a running total, for the next few days. The numbers come from NOAA's 3 km forecast model, the RRFS (Rapid Refresh Forecast System).

This is not an official forecast. It is one model's raw output. For forecasts and warnings, go to the [National Weather Service](https://www.weather.gov/).

## How it works

NOAA publishes each RRFS run in an open bucket, `noaa-rrfs-ops-pds`. The runs of 00, 06, 12 and 18 UTC reach 84 hours and are whole about 2 h 45 min to 3 h 45 min after they start. The runs of 03, 09, 15 and 21 UTC stop at 18 hours, so this page does not use them.

A GitHub Action ([publish.yml](.github/workflows/publish.yml)) looks for a new whole run several times after each is due. It reads only the hourly rain from each file (byte ranges taken from the `.idx`), decodes it, cuts the map into 792 tiles of 50 x 50 points, and deploys them with the page. The tiles are never committed, so the repository does not grow.

Why tiles, measured on the run of 12 UTC, Dec 31 2026:

| | Download for one place |
|---|---|
| Browser reads NOAA's files itself | 13.4 MB, 168 requests |
| Browser reads one tile, for the chart | 11 kB (median), 103 kB (largest) |
| ... and the tiles around it, for the map | 370 kB at San Diego in a storm (6 tiles) |

The price is that the page depends on the schedule. If a newer whole run is due and the tiles are behind, the page checks NOAA's bucket and offers a button that reads the run directly, using the same decoder in a web worker. The same button appears if the tiles cannot be loaded. A run that is still being published is not used until its last hour is out.

The map shows the rain within about 75 km, for the whole forecast, for each hour, or added up so far, drawn from the same tiles. The play button steps through the hours, and one tracking line moves through both charts with the map. Clicking or dragging on a chart moves the line there.

Roads, coasts, borders and towns are in `site/base/`, cut into the same tiles, so no map service is used. `scripts/build-basemap.mjs` makes them from the US Census Bureau's TIGER/Line primary and secondary roads (2024) and county boundaries (2023), and from [Natural Earth](https://www.naturalearthdata.com/) for Canada, Mexico and the lakes; these are in the public domain. The coastline is from [OpenStreetMap](https://www.openstreetmap.org/copyright), prepared by [osmdata.openstreetmap.de](https://osmdata.openstreetmap.de/), because the Census outlines treat bays such as San Diego Bay as land. It is simplified, without piers and narrow slips, and stays under the [ODbL](https://opendatacommons.org/licenses/odbl/). Towns are from [GeoNames](https://www.geonames.org/) (CC BY 4.0).

The address field uses [Photon](https://photon.komoot.io/), a free service by komoot built on [OpenStreetMap](https://www.openstreetmap.org/copyright) data. It allows fair use without a key. A house number it does not know gives the street instead, which is close enough for a 3 km grid.

## Location and privacy

The browser is asked for a location only when the crosshair button is pressed. The position stays in the browser and is not stored. The page requests the few tiles around the place from GitHub Pages, so that server can tell roughly where was looked at, to within some tens of kilometers. Reading directly from NOAA does not tell NOAA the place. Text typed into the address field goes to Photon, in Germany, while it is typed; the page sends nothing else there, not even the current place.

An address or coordinates that are entered go into the page's link after the `#`, such as `#32.72,-117.16`, so that a place can be bookmarked. Browsers do not send that part to a server. A position from the device goes there only if Show is pressed afterwards.

## Accuracy

- The hourly amounts are in steps of 1/16 mm in NOAA's files, and the page keeps them exactly.
- `test/` compares the GRIB2 decoder and the map projection with ECMWF's eccodes: two whole RRFS fields must match bit for bit.
- `scripts/compare.py` checks finished tiles against eccodes at eight places, three of them in the mountains.
- The running total adds the hourly amounts. Compared with the model's own 84-hour total it differs by 0.06 mm at the median point and 0.9 mm at most, from rounding.
- The amounts include melted snow.

## Use it locally

```
npm test
npm run tiles                       # downloads about 13 MB, writes site/data/
python -m http.server -d site 8000
python scripts/compare.py           # needs: pip install eccodes numpy
```

There is nothing to install for the page or the tiles (Node 20 or later).

GitHub turns off scheduled workflows in a public repository after 60 days without a commit. If that happens, turn it on again under Actions; until then the page offers the direct reader.

## License

MIT. The forecast data are NOAA's and in the public domain.
