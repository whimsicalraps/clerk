# clerk
web utility for atrium

public hosted at: https://atrium.whimsicalraps.com/clerk/

bleeding edge dev version at: https://atrium.whimsicalraps.com/dev/clerk/

# documentation
see the [atrium manual](https://atrium.whimsicalraps.com/manual/the-clerk/) for instructions & troubleshooting steps.

# testing
you'll want to spin up a real server if you want to test the "update to latest" firmware command as it needs to fetch from github & our server.
```
python3 -m http.server
```
otherwise you can just load index.html in your browser and refresh while you play around.

# credits
clerk was mainly written by @moonblind with some tweaks & fixes by @trentgill.

it is built on top of, or by heavily mutating:
* [jszip](http://stuartk.com/jszip)
* [dfu-util](https://github.com/devanlai/webdfu/tree/gh-pages)
* [web-druid](https://github.com/dessertplanet/web-druid)

# contributing
we are NOT accepting PRs publicly at this time.

# license
clerk is GPLv3.0 licensed.
this project is open-source because we are legally required to.

there's a lot of great open-source projects out there. this is not one. please don't try and learn from or emulate it.
