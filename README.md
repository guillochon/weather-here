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

The map shows the rain within about 75 km, for the whole forecast or for one hour, drawn from the same tiles. Coasts, borders and towns are in one file for the whole area (166 kB compressed), made by `scripts/build-basemap.mjs` from [Natural Earth](https://www.naturalearthdata.com/), which is in the public domain. No map service is used.

## Location and privacy

The browser is asked for a location only when the crosshair button is pressed. The position stays in the browser and is not stored. The page requests the few tiles around the place from GitHub Pages, so that server can tell roughly where was looked at, to within some tens of kilometers. Reading directly from NOAA downloads the whole map and sends no place.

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
