# atrium-web-manager
web utility for atrium

# roadmap

### settings
should be all set.

### presets
should be all set, but still need:
- batch download (use jszip to package them up)
- grab name field from the preset if it exists, or append the date to the filename

### firmware update
- check DFU status first, then do serial, and polish UI

### UI/UX
- disable everything unless a device is connected


# testing
```
python3 -m http.server
```

# notes

## DFU
we can improve the upload times by messing with the actual DFU file i believe -- setting chunk sizes and polling rates.
for UX: check if there is anything in bootloader mode _first_ (in case someone has a bricked atrium that can't talk to serial), and then otherwise do the serial check to put it into bootloader mode. maybe there's a UX pattern to explore here where we make updating kind of annoying just because we don't want people to have to mess with it that much?
