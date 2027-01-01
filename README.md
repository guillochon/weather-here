# Weather here

**<https://guillochon.github.io/weather-here/>**

A page that shows the rain and snow at one place, hour by hour and as a running total: what fell in the last three days and what is expected in the next few. It shows temperature, wind and the sky (clouds, UV index and visibility) in the same way. The forecast is from NOAA's 3 km model, the RRFS (Rapid Refresh Forecast System); the measured rain is from NOAA's MRMS (Multi-Radar Multi-Sensor), an estimate from radar and rain gauges; the past temperature, wind, clouds and visibility are from NOAA's RTMA (Real-Time Mesoscale Analysis), an estimate from weather stations and satellites.

This is not an official forecast. It is one model's raw output. For forecasts and warnings, go to the [National Weather Service](https://www.weather.gov/).

## How it works

NOAA publishes each RRFS run in an open bucket, `noaa-rrfs-ops-pds`. The runs of 00, 06, 12 and 18 UTC reach 84 hours and are whole about 2 h 45 min to 3 h 45 min after they start. The runs of 03, 09, 15 and 21 UTC stop at 18 hours, so this page does not use them.

A GitHub Action ([publish.yml](.github/workflows/publish.yml)) looks about twice an hour for a new whole run or a newly measured hour. GitHub starts scheduled workflows late and skips many, so each run starts the next one after a wait of 30 minutes (the wait timer of the environment `next-update`, which keeps no machine busy); the schedule is only there to start that chain again if it breaks. It reads only the fields it needs from each forecast file (byte ranges taken from the `.idx`), decodes it, cuts the map into 792 tiles of 50 x 50 points, and deploys them with the page. Downloads are kept in the Action's cache, so each hour is normally read once or twice. The tiles are never committed, so the repository does not grow.

The measured rain is MRMS `MultiSensor_QPE_01H`, from the open bucket `noaa-mrms-pds`: hourly amounts on a 0.01 degree grid. Pass 2, with more gauges, is out about an hour after the hour ends; until then the newest hour is from pass 1, out after 15 minutes. `scripts/mrms.mjs` reads the files and takes the mean of the 3 x 3 cells around each forecast point, about 3 km, so that both kinds of rain are on the same grid and go into the same kind of tiles. On the page, measured rain is used up to the newest measured hour and the forecast after it, and the running total carries on from one to the other. If the measured rain cannot be had, the forecast is shown alone.

For the measured hours the page also shows what had been forecast: the day-ahead forecast. NOAA keeps the old runs in the same bucket. Each past hour is taken from the long run that started 24 to 29 hours before it, so that all are judged at nearly the same distance. Hour by hour, a storm that comes a little early or passes a little to the side looks like a large error; the totals are the fairer comparison.

The shaded range on the running total is from the lowest to the highest of six forecasts: the main RRFS run and the five other versions of it (`rrfsens`, members 1 to 5) that NOAA runs with other starting conditions, edges and physics. They belong to its ensemble, REFS, which also counts older runs and the HRRR. They reach 60 hours. The Action adds up each version from the first hour of the running total and keeps only the lowest and highest total, rounded outwards to 1/4 mm. For the measured hours the versions of the day-ahead forecast are added up in the same way; as these come from about a dozen runs, chance differences partly cancel, so that range is likely narrower than one single run would give. After 60 hours the page carries the range on with the main forecast's rain, at the same width and drawn fainter; the real uncertainty keeps growing. Six forecasts are a rough guide: what happens can lie outside.

Snow is stacked on the rain in the charts and laid over it in purple on the map. It is always counted as the water it melts to, so that it adds up with the rain; it is not a depth. For the forecasts it is the model's own hourly snow (`TSNOWP`), a part of the hourly total (`APCP`). The model works the two out a little differently, so that at a few points the snow is more than the total; there it is cut to the total. Sleet and freezing rain stay with the rain.

NOAA publishes no hourly measured snow, so the measured rain is split by the page's own estimate. MRMS `PrecipFlag` says every two minutes what kind of rain the radars see; `scripts/mrms.mjs` takes four moments of each hour, and the share of snow among the cells around the forecast point. Where the radars see nothing although some fell, often behind mountains, it counts as snow if the air at 2 m was at 0.5 °C or less in a forecast 4 to 9 hours old. Tested at four hours of Dec 29 to 31 2026 where the radars do see, that rule agreed with them at 94% of the points in the west and in the east; the model's own share of snow did so at 91% and 86%.

Why tiles, measured on the run of 12 UTC, Dec 31 2026:

| | Download for one place |
|---|---|
| Browser reads NOAA's files itself | 13.4 MB, 168 requests |
| Browser reads one tile, for the chart | 11 kB (median), 103 kB (largest) |
| ... and the tiles around it, for the map | 370 kB at San Diego in a storm (6 tiles) |

The price is that the page depends on the schedule. If a newer whole run is due and the tiles are behind, the page checks NOAA's bucket and offers a button that reads the run directly, using the same decoder in a web worker. The same button appears if the tiles cannot be loaded. A run that is still being published is not used until its last hour is out.

The map shows the rain within about 75 km (150 km when zoomed out), for the past three days, for what is still to come, for each hour, or adding up, drawn from the same tiles. The play button steps through the hours, and one tracking line moves through both charts with the map. Clicking or dragging on a chart moves the line there. Dragging the map moves the place, and the charts follow from the tiles already loaded; the wheel or a pinch zooms, and scrolling sideways moves the map.

The switch at the top changes the page from rain to temperature, wind or sky. Temperature and wind come from the same files of the main forecast: the air at 2 m (`TMP`), the wind at 10 m (`UGRD`, `VGRD`) and the gusts (`GUST`), at each full hour. They have no range. The wind in the files is along the rows and columns of the grid; `scripts/build-tiles.mjs` turns it to true north. Temperature is kept in steps of 0.25 °C, wind and gusts in steps of 0.5 m/s, and the direction in sixteenths of a turn. These fields are far less smooth than rain: about 500 MB are read for each run, and the finished tiles (45 MB and 110 MB) are kept in the Action's cache instead of the downloads. The others are also shown as mini charts under each page's own, of the sky only the clouds. The browser loads the tile of the place at once, and those around it, for the map, only when it is chosen: about 60 kB and 140 kB for a tile. If they cannot be made, the rain is published without them and the switch does not offer them.

Their past three days are from RTMA, in the open bucket `noaa-rtma-pds`: every hour a short forecast is corrected with weather stations, on a 2.5 km grid. It is out about 50 minutes after the hour, so it ends an hour or so before the measured rain does. `scripts/rtma.mjs` takes the nearest RTMA point for each forecast point; the far northeast corner of the map, at sea, is outside RTMA and stays empty. What had been forecast a day ahead for those hours comes from the older runs, chosen as for the rain. About 23 MB are read for each new hour and 150 MB for each new run. The estimates and the forecast are two products, so the line is broken between them and can jump. The two sets of past tiles are about as large as those of the forecast; the whole site, with the sky, is about 700 MB of the 1 GB that GitHub Pages allows.

The sky page shows the share of the sky that is clouded (`TCDC`) and the visibility (`VIS`), from the same files, and for the past from RTMA. Clouds are kept in steps of 5%, visibility in steps of 0.2 km up to 16 km, where RTMA ends. The model counts thin high clouds in full, while RTMA, whose clouds come mostly from satellites, often does not, so that the two can be far apart.

No UV index is in these files, so the page works it out (`site/lib/uv.js`), along the lines of the [Weather Service's method](https://www.epa.gov/sunsafety/calculating-uv-index-0). Under a clear sky it is 12.5 x (sine of the sun's height)^2.42 x (ozone / 300)^-1.23 (Madronich 2007, *Photochemistry and Photobiology* 83, 1537), and 6% more for each km of height. The ozone is from NOAA's global forecast (GFS, in `noaa-gfs-bdp-pds`), every 6 hours and 2 degrees; the height is that of the model's ground. Clouds then weaken it. For the forecasts that is the model's sunlight on the ground (`DSWRF`) divided by what it would be without clouds (`CSDSF`). RTMA has no sunlight, so for the past the Weather Service's numbers are used: scattered clouds let 89% through, broken 73%, overcast 31%. That is too little under thin high clouds: where the forecast had only those, 87% or more of the light came through at nine points in ten on Jan 1, 2027. Haze, snow on the ground and gaps in the clouds are left out. The thin line shows the index for a clear sky.

Roads, coasts, borders and towns are in `site/base/`, cut into the same tiles, so no map service is used. `scripts/build-basemap.mjs` makes them from the US Census Bureau's TIGER/Line primary and secondary roads (2024) and county boundaries (2023), and from [Natural Earth](https://www.naturalearthdata.com/) for Canada, Mexico and the lakes; these are in the public domain. The coastline is from [OpenStreetMap](https://www.openstreetmap.org/copyright), prepared by [osmdata.openstreetmap.de](https://osmdata.openstreetmap.de/), because the Census outlines treat bays such as San Diego Bay as land. It is simplified, without piers and narrow slips, and stays under the [ODbL](https://opendatacommons.org/licenses/odbl/). Towns are from [GeoNames](https://www.geonames.org/) (CC BY 4.0).

The address field uses [Photon](https://photon.komoot.io/), a free service by komoot built on [OpenStreetMap](https://www.openstreetmap.org/copyright) data. It allows fair use without a key. A house number it does not know gives the street instead, which is close enough for a 3 km grid.

## Location and privacy

The browser is asked for a location only when the crosshair button is pressed. The position stays in the browser and is not stored. The page requests the few tiles around the place from GitHub Pages, so that server can tell roughly where was looked at, to within some tens of kilometers. Reading directly from NOAA does not tell NOAA the place. Text typed into the address field goes to Photon, in Germany, while it is typed; the page sends nothing else there, not even the current place.

`&temperature`, `&wind` or `&sky` at the end of the link opens the page with that on show. An address or coordinates that are entered, or a place the map is dragged to, go into the page's link after the `#`, such as `#32.72,-117.16`, so that a place can be bookmarked. Browsers do not send that part to a server. A position from the device goes there only if Show is pressed afterwards, even if the map is dragged from it.

## Accuracy

- The hourly amounts are in steps of 1/16 mm in NOAA's files, and the page keeps them exactly.
- `test/` compares the GRIB2 decoder and the map projection with ECMWF's eccodes: two whole RRFS fields must match bit for bit.
- `scripts/compare.py` checks finished tiles against eccodes at eight places, three of them in the mountains.
- The running total adds the hourly amounts. Compared with the model's own 84-hour total it differs by 0.06 mm at the median point and 0.9 mm at most, from rounding.
- `scripts/compare_past.py` checks the tiles of measured rain against eccodes at nine places, every sixth hour: they agree to within rounding (1/128 mm).
- `scripts/compare_was.py` checks the day-ahead forecasts against eccodes in the same way, including that each is for the right hour.
- `scripts/compare_range.py` checks the ranges against eccodes at seven places, for every hour.
- `scripts/compare_snow.py` checks the snow against eccodes at every point of the map, for some hours of each kind. That shows it is worked out as described, not that the split of the measured rain is right.
- `scripts/compare_more.py` checks temperature, wind and gusts against eccodes at every point of the map for four hours. It works out true north from the latitudes and longitudes eccodes gives, not from the page's own projection.
- `scripts/compare_before.py` does the same for the past temperature and wind and their day-ahead forecasts, at 400 points and four hours, and looks for the nearest RTMA point itself.
- `scripts/compare_sky.py` checks clouds, visibility, the light they let through, the height of the ground and the ozone against eccodes at 300 points.
- The UV index agrees to within half a point with the Weather Service's bulletin for Jan 1, 2027 at Miami, Phoenix and Denver, for a clear sky. It has not been checked in summer.
- RTMA is an estimate too: good near weather stations, less sure in the mountains, where they are few.
- MRMS is an estimate. It is less sure where mountains block the radars, and the far corners of the map are out of reach (gray).
- The amounts include melted snow, and the range of six forecasts is of rain and snow together.

## Use it locally

```
npm test
npm run tiles                       # downloads about 5 GB the first time, writes site/data/
python -m http.server -d site 8000
python scripts/compare.py           # needs: pip install eccodes numpy
python scripts/compare_past.py
python scripts/compare_was.py
python scripts/compare_snow.py
python scripts/compare_more.py
python scripts/compare_before.py
python scripts/compare_sky.py
python scripts/compare_range.py        # uses what npm run tiles left in cache/
```

There is nothing to install for the page or the tiles (Node 20 or later).

GitHub turns off a workflow with a schedule in a public repository after 60 days without a commit, and that stops the chain too. If that happens, turn it on again under Actions; until then the page offers the direct reader.

## License

MIT. The forecast and the measured rain are NOAA's and in the public domain.
