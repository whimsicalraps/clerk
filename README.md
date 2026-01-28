# atrium-web-manager
web utility for atrium

# TODO

- establish settings API (1. a list of settings and their options, and 2. how to actually save them to atrium)
- upload/download API
- batch download (use jszip to package them up)
- DFU hookup

# testing
```
python3 -m http.server
```

# notes

## DFU
we can improve the upload times by messing with the actual DFU file i believe -- setting chunk sizes and polling rates.
for UX: check if there is anything in bootloader mode _first_ (in case someone has a bricked atrium that can't talk to serial), and then otherwise do the serial check to put it into bootloader mode. maybe there's a UX pattern to explore here where we make updating kind of annoying just because we don't want people to have to mess with it that much?
