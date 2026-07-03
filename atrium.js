class atriumConnection {
    static FILTERS = [
        { usbVendorId: 0xCAFE, usbProductId: 0x52A4 },
        // { usbVendorId: 0xCAFE, usbProductId: 0x52A4 }, // crow etc.
    ];

    constructor() {
        this.port = null;
        this.reader = null;
        this.writer = null;
        this.isConnected = false;
        this.connecting = false; // manage auto-connection
        this.readableStreamClosed = null;
        this.writableStreamClosed = null;
        this.onDataReceived = null;
        this.onConnectionChange = null;
        this.lineBuffer = ''; // Buffer for incomplete lines

        // Mirrors druid's serial quirk workaround: when a write lands
        // exactly on a 64-byte boundary, append an extra newline.
        this._textEncoder = new TextEncoder();

        this.version = "0.0.0";
        this.updating = false;
        this.updated = false;

        // check if we have webserial access:
        if ('serial' in navigator) {
            window.app = botanist;
        } else {
            document.getElementById('splash-text').textContent = "Please use a browser which supports WebUSB!\nChromium based browsers work well (Brave, Opera, Chrome, Edge)";
            document.getElementById('atriumConnectionBtn').disabled = true;
            return;
        }

        // setup listeners for serial connection events
        navigator.serial.addEventListener("connect", () => {
            console.log("Serial device connected.");
            this.autoConnect();
        });

        navigator.serial.addEventListener("disconnect", (event) => {
            console.log("Serial device disconnected.");
            if (event.target === this.port) {
                this.disconnect();
            }
        });

        // Try to reconnect immediately if we already have permission.
        this.autoConnect();
    }

    async autoConnect() {
        // Don't interfere with an existing connection or DFU.
        if (this.isConnected || this.connecting || this.updating)
            return;

        this.connecting = true;
        try {
            await this.connectKnownDevice();
        }
        catch (err) {
            console.log(err);
        }
        finally {
            this.connecting = false;
        }
    }

    async connectKnownDevice() {
        const ports = await navigator.serial.getPorts();
        const port = ports.find(port => {
            const info = port.getInfo();
            return atriumConnection.FILTERS.some(filter =>
                info.usbVendorId === filter.usbVendorId &&
                info.usbProductId === filter.usbProductId
            );
        });

        if (!port) // failed to connect to a known device
            return false;

        // found! now connect to it
        this.port = port;
        await this.openPort();
        return true;
    }

    async connect() {
        // manually check if we already have permission for a connected device
        if (await this.connectKnownDevice())
            return;

        // else request access to a new port
        this.port = await navigator.serial.requestPort({
            filters: atriumConnection.FILTERS
        });
        await this.openPort();
    }

    async openPort() {
        // Open the connection.
        await this.port.open({
            baudRate: 115200,
            dataBits: 8,
            stopBits: 1,
            parity: "none",
            flowControl: "none"
        });
        this.isConnected = true;

        // setup reader/writer
        const textDecoder = new TextDecoderStream();
        this.readableStreamClosed = this.port.readable.pipeTo(textDecoder.writable);
        this.reader = textDecoder.readable.getReader();

        const textEncoder = new TextEncoderStream();
        this.writableStreamClosed = textEncoder.readable.pipeTo(this.port.writable);
        this.writer = textEncoder.writable.getWriter();

        // todo: break into a separate function, where we flush the entire atrium output stream until we get ^^v...
        // shim: grab the version number before anything else.
        this.write("^^v");
        // let { value, done } = await this.reader.read();
        // this.write("^^v");

        this.startReading();

        if (this.onConnectionChange) {
            this.onConnectionChange(true);
        }
    }

    async startReading() {
        try {
            while (this.isConnected) {
                const { value, done } = await this.reader.read();
                if (done) break;
                if (value) {
                    console.log("reading: ", value);
                }
                if (value && this.onDataReceived) {
                    // Add to buffer
                    this.lineBuffer += value;
                    
                    // Process complete lines (ending with \n)
                    // shim: catch ^^v properly:
                    if (value.includes("^^version")) {
                        this.onDataReceived(value);
                        continue;
                    }
                    let newlineIndex;
                    while ((newlineIndex = this.lineBuffer.indexOf('\n')) !== -1) {
                        const line = this.lineBuffer.substring(0, newlineIndex);
                        this.lineBuffer = this.lineBuffer.substring(newlineIndex + 1);
                        
                        if (line) {
                            this.onDataReceived(line);
                        }
                    }
                }
            }
        } catch (error) {
            console.error('Read error:', error);
            if (this.isConnected) {
                // Close streams but keep port reference
                this.isConnected = false;
                this.shouldReconnect = false;
                
                if (this.reader) {
                    await this.reader.cancel().catch(() => {});
                }
                if (this.writer) {
                    await this.writer.close().catch(() => {});
                }
                
                this.reader = null;
                this.writer = null;
                this.lineBuffer = ''; // Clear buffer on disconnect
                
                if (this.port) {
                    await this.port.close().catch(() => {});
                    this.port = null;
                }
                
                if (this.onConnectionChange) {
                    console.log("onConnectionChange");
                    this.onConnectionChange(false, 'device disconnected. please reconnect > ' );
                }
            }
        }
    }

    async write(data) {
        console.log(`sending: ${data}`);
        if (!this.isConnected || !this.writer) {
            throw new Error('Not connected');
        }
        
        try {
            let payload = String(data);
            const byteLen = this._textEncoder.encode(payload).length;
            if (byteLen % 64 === 0) {
                payload += '\n';
            }

            await this.writer.write(payload);
        } catch (error) {
            console.error('Write error:', error);
            throw error;
        }
    }

    async writeLine(line) {
        await this.write(line + '\r\n');
    }

    async disconnect() {
        this.isConnected = false;

        if (this.reader) {
            await this.reader.cancel().catch(() => {});
            await this.readableStreamClosed.catch(() => {});
        }

        if (this.writer) {
            await this.writer.close().catch(() => {});
            await this.writableStreamClosed.catch(() => {});
        }

        if (this.port) {
            await this.port.close().catch(() => {});
        }

        this.port = null;
        this.reader = null;
        this.writer = null;

        if (this.onConnectionChange) {
            this.onConnectionChange(false);
        }
    }
}

class AtriumManagerApp {
    constructor() {
        this.atrium = new atriumConnection();
        this.atrium.onConnectionChange = (connected, error) => {
            this._updateConnectionUI(connected, error);
        };
        this.atrium.onDataReceived = (line) => {
            this._handleSerialData(line);
        };

        this.connectBtn = document.getElementById('atriumConnectionBtn');
        this.connectedVersion = document.getElementById('connectedVersion');

        this.tabButtons = Array.from(
            document.querySelectorAll('.tab-btn')
        );
        this.tabPanes = Array.from(
            document.querySelectorAll('.tab-pane')
        );

        // settings
        this.bbdSelect = document.getElementById('bbd');
        this.touchplateSelect = document.getElementById('touchplate');
        this.ledSelect = document.getElementById('led');

        this.saveSettingsBtn = document.getElementById('saveSettingsBtn');


        // presets
        this.presetDownloadButtons = Array.from(
            document.querySelectorAll('.preset-download-btn')
        );

        this.presetUploadButtons = Array.from(
            document.querySelectorAll('.preset-upload-btn')
        );

        this.presetLabels = Array.from(
            document.querySelectorAll('.preset-label')
        );

        // hidden file upload to be reused for each preset
        this.presetFileInput = document.createElement('input');
        this.presetFileInput.type = 'file';
        this.presetFileInput.accept = '.lua';
        this.presetFileInput.style.display = 'none';
        document.body.appendChild(this.presetFileInput);

        // keep track of the current preset index that's being downloaded
        this.pendingDownloadPreset = null;
        // the current index being uploaded
        this.pendingUploadPreset = null;
        // preset built line by line while downloading
        this.tempPreset = null;

        // updates
        this.enterBootloaderBtn = document.getElementById('enterBootloaderBtn');
        this.release = null;
        this.initRelease();

        this._checkVersioning();

        document.querySelectorAll('.info-toggle').forEach(button => {
            button.addEventListener('click', function () {
                const item = this.closest('.setting-item');
                item.classList.toggle('expanded');
            });
        });

        // bindings
        this._bindTabEvents();
        this._bindSettingsChangeEvents();
        this._bindPresetEvents();
        this._bindConnectionEvents();
        this._bindSettingsEvents();

        this.firmware = null;
    }


    _bindSettingsChangeEvents() {
        this.bbdSelect.addEventListener("change", (event) => {
            this._writeSettingTemporarily("bbd", event.target.value);
        });
        this.touchplateSelect.addEventListener("change", (event) => {
            this._writeSettingTemporarily("touchplate", event.target.value);
        });
        this.ledSelect.addEventListener("change", (event) => {
            this._writeSettingTemporarily("led", event.target.value);
        })
    }

    _writeSettingTemporarily(k, v) {
        this.atrium.writeLine(`gset('${k}', '${v}')`);
    }

    _bindTabEvents() {
        this.tabButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                this.switchTab(btn.dataset.tab);
            });
        });
    }

    switchTab(tabId) {
        if(tabId === "firmwareTab"){
            console.log("selected firmware tab");
            this.atrium.updated = false; // unmark flag to return to normal usage
            this._updateFirmwareTabText(this.atrium.version);
        }
        this.tabButtons.forEach(btn => {
            btn.classList.toggle('active',btn.dataset.tab === tabId);
        });

        this.tabPanes.forEach(pane => {
            pane.classList.toggle('active', pane.id === tabId);
        });
    }

    _bindConnectionEvents() {
        if (!this.connectBtn) return;

        this.connectBtn.addEventListener('click', async () => {
            if (this.atrium.isConnected) {
                await this.atrium.disconnect();
            } else {
                await this.atrium.connect();
            }
        });
    }

    _updateConnectionUI(connected, error) {
        if (!this.connectBtn) return;

        if (connected) {
            this.connectBtn.classList.remove('pulsing');
            this.connectBtn.textContent = 'Connected';
            this.connectBtn.classList.add('connected');
            if (document.getElementById('splash').classList.contains('active')) {
                this.switchTab('settingsTab');
            }
            this._checkVersioning();
        } else {
            this.connectBtn.classList.add('pulsing');

            if (this.atrium.updating) {
                this.connectBtn.textContent = 'Updating...';
            } else { // reset version string on disconnection
                this.atrium.version = "0.0.0";
                this._checkVersioning();
                this.connectBtn.textContent = 'Connect';
            }
            this.connectBtn.classList.remove('connected');
            if (error) {
                console.warn('atrium connection error:', error);
            }
            this.connectedVersion.textContent = '';
        }
    }

    _updateFirmwareTabText(preamble) {
        if( this.atrium.updated === true ){
            console.log("updated override");
            preamble = "updated";
        } else if( this.isVersionEqual(preamble, "0.0.0") // 0.0.0 shows new default [not connected]
                || this.isVersionEqual(preamble, "1.2.0") // 1.2.0
                || (this.isVersionGreater(preamble, "1.2.0") // >1.2.0
                    && !this.isVersionGreater(preamble, "9.9.9"))) { // <9.9.9 [allows strings to pass]
            preamble = "modern";
        } else if( this.isVersionGreater(preamble, "0.0.0")     // greater than 0.0.0
               && !this.isVersionGreater(preamble, "1.2.0")){ // and less than 1.2.0
            preamble = "default";
        }
        console.log(`switch to view: ${preamble}`);
        const dfu_divs = document.querySelectorAll('div[data-preamble-version]');
        dfu_divs.forEach(div => {
            const version = div.getAttribute('data-preamble-version'); // which preamble section
            if (version == preamble) {
                div.style.display = ''; // enable it
            } else {
                div.style.display = 'none'; // hide it
            }
        });
    }

    _stringToVersion(str) {
        const [, major, minor, patch, suffix] = str.match(/\D*(\d+)\.(\d+)\.(\d+)(.*)/);
        return `${major}.${minor}.${patch}${suffix}`;
    }

    _checkVersioning() {
        // preset checking...
        if (!this.isVersionGreater("1.1.0", this.atrium.version)) {
            this.atrium.writeLine("gget()");
        }
        const divs = document.querySelectorAll("div[data-version]");
        divs.forEach(div => {
          const divVersion = div.getAttribute("data-version");
          if (this.isVersionGreater(divVersion, this.atrium.version)) {
            this.disableDivContent(div);
          } else {
            this.enableDivContent(div);
          }
        });
        if (this.atrium.isConnected && this.atrium.version != "0.0.0") {
            this.connectedVersion.textContent = `current version: ${this.atrium.version}`;
        }
        // modify DFU preamble text
        this._updateFirmwareTabText(this.atrium.version);

        this.initRelease();

        if (this.release != null && this.atrium.isConnected && 
            this.isVersionGreater(this.release.tag_version, this.atrium.version)) {
            document.querySelector('[data-tab="firmwareTab"]').classList.add('pulsing');
        } else {
            document.querySelector('[data-tab="firmwareTab"]').classList.remove('pulsing');
        }
    }

    _bindSettingsEvents() {
        if (!this.saveSettingsBtn) return;

        this.saveSettingsBtn.addEventListener('click', () => {
            this.saveSettingsToAtrium();
        });
    }

    // "bbd": normal", "grit",
    // "touchplate": "normal", "sensitive", "hyper"
    // "led": "normal", "dim", "bright"
    async saveSettingsToAtrium() {
        if (!this.atrium.isConnected) return;

        const settings = this._collectSettings();
        const command = this._serializeSettings(settings);

        try {
            await this.atrium.write("^^s");
            await this.delay(200);
            await this.atrium.write(command);
            await this.delay(100);
            await this.atrium.write("^^w");
            console.log('Settings sent:', command);
        } catch (err) {
            console.error('Error sending settings:', err);
        }
    }

    _collectSettings() {
        return {
            bbd: this.bbdSelect?.value,
            touchplate: this.touchplateSelect?.value,
            led: this.ledSelect?.value
        };
    } 

    _serializeSettings(settings) {
        const cmd = Object.entries(settings)
            .filter(([, v]) => v != null)
            .map(([k, v]) => `gset('${k}','${v}')`)
            .join('\n');

        const init = `--- global settings\nfunction init()\n${cmd}\nend\n\r`
        return init;
    }

    _bindPresetEvents() {
        this.presetDownloadButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                const presetNumber = btn.dataset.preset;
                this.downloadPreset(presetNumber);
            });
        });
        this.presetUploadButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                const presetNumber = btn.dataset.preset;
                this._selectPresetFile(presetNumber);
            });
        });

        this.presetFileInput.addEventListener('change', () => {
            this._handlePresetFileSelected();
        });
    }

    async downloadPreset(presetNumber) {
      if (!this.atrium.isConnected) {
        return;
      }

      // save the preset we're operating on
      this.pendingDownloadPreset = presetNumber;

      try {
        // ^^p1 .. ^^p5 (^^p0 is the template)
        await this.atrium.write(`^^p${presetNumber}`);
        // once the atrium command is written, _handleSerialData will actually read the preset...
      } catch (err) {
        // TODO: error handling, both here and in _handleSerialData
        console.error('preset download failed:', err);
        this.pendingDownloadPreset = null;
      }
    }

    _handleSerialData(data) {
        var line = data.replace(/\r/g, '');
        if (!line) return;
        
        // we're handling a preset download...
        if (this.pendingDownloadPreset) {
            // receive ^^pX, haven't started making a file
            if (line.includes('^^p') && !this.tempPreset) {
                // begin making a file...
                this.tempPreset = '';
                return;
            }
            // we already started making the new preset, so just add onto it...
            if (this.tempPreset != null) {
                // done condition:
                if (line.includes('^^p')) {
                    line = line.replace(/^\^\^p\s?/, '');
                    this.tempPreset += line;
                    // done assembling the preset, so then...
                    const presetNumber = this.pendingDownloadPreset;
                    this._downloadFile(
                        `patch_${presetNumber}.lua`,
                        this.tempPreset
                    );
                    // free the pending preset so we can download another.
                    // TODO: ensure this gets reset, somehow, if the download fails?
                    this.pendingDownloadPreset = null;
                    this.tempPreset = null;
                    return;
                }
                // no ^^u, so still part of the preset, just add it.
                this.tempPreset += line + "\n";
            }
        } else {
            if (line.includes("^^")) {
                if (line.includes("#gget")) { // settings fetch at startup.
                    const settings = Object.fromEntries(
                        line.match(/\{([^}]*)\}/)[1]
                        .split(',')
                        .map(p => p.split('=').map(s => s.replace(/"/g, '').trim()))
                    );
                    this._setSettingsOnConnect(settings);
                } else if (line.includes("version")) {
                    const str = line.match(/'([^']*)'/)[1]; // extract the version string (unquoted)
                    this.atrium.version = this._stringToVersion(str)
                    this._checkVersioning();
                } else if (line.includes("wp")) {
                    const writtenPreset = line.match(/\d+/)[0];
                    let match = this.presetLabels.find(
                      el => el.dataset.preset === writtenPreset
                    );
                    if (match) { 
                        match.textContent = `Patch ${writtenPreset}`;
                    }
                }
            }
            return;
        }
    }

    _setSettingsOnConnect(settings) {
        for (const [k, v] of Object.entries(settings)) {
          document.getElementById(k).value = v;
        }
    }

    _downloadFile(filename, content) {
        const blob = new Blob([content], { type: 'text/plain' });
        const url = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();

        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    _selectPresetFile(presetNumber) {
        if (!this.atrium.isConnected) {
            return;
        }

        this.pendingUploadPreset = presetNumber;
        this.presetFileInput.value = '';
        this.presetFileInput.click();
    }

    _handlePresetFileSelected() {
        const file = this.presetFileInput.files[0];
        if (!file || !this.pendingUploadPreset) return;

        const reader = new FileReader();

        reader.onload = async () => {
            const text = reader.result;

            try {
                let match = this.presetLabels.find(
                  el => el.dataset.preset == this.pendingUploadPreset
                );
                match.textContent = `Patch ${this.pendingUploadPreset} uploading...`;

                const lines = text.split(/\r?\n/);
                // ^^sc for scroll, ^^s1 .. ^^s5 for presets 1 to 5, ^^s0 for template.
                await this.atrium.write(`^^s${this.pendingUploadPreset}\n`);
                await this.delay(200);
                for (const line of lines) {
                    await this.atrium.writeLine(line);
                    await this.delay(1);
                }
                await this.delay(100);
                await this.atrium.write("^^w"); // or ^^e to execute immediately.
                console.log(
                    `uploaded preset: ${this.pendingUploadPreset}`,
                    text
                );
            } catch (err) {
                console.error('preset upload error:', err);
            } finally {
                this.pendingUploadPreset = null;
            }
        };

        reader.readAsText(file);
    }


    async fetchLatestRelease() {
        const url = "https://api.github.com/repos/whimsicalraps/atrium-firmware/releases/latest";

        const response = await fetch(url, {
            headers: {
                "Accept": "application/vnd.github+json"
            }
        });

        if (!response.ok) {
            throw new Error(`github error: ${response.status} ${response.statusText}`);
        }

        return await response.json();
    }

    renderRelease() {
        const releaseNotesElement = document.getElementById("release-notes");
        var isLatest = this.isVersionEqual(this.atrium.version, this.release.tag_version);
        const title = `${this.release.name || this.release.tag_name}${isLatest ? " <span class='up-to-date'>[up to date!]</span>" : ""}`;

        if (releaseNotesElement) {
            releaseNotesElement.innerHTML = `
                <h2>${title}</h2>
                <pre style="white-space: pre-wrap;">${this.release.body.split('\r')[0]}</pre>
                <br/><a href="${this.release.html_url}">view full release notes</a>
            `;
        }
    }


    // todo: error check
    async initRelease() {
        this.release = await this.fetchLatestRelease();
        this.release.tag_version = this._stringToVersion(this.release.tag_name);
        this.firmwareFilename = this.release.assets.find(asset =>
            asset.name.toLowerCase().endsWith(".dfu")
        ).name;

        this.renderRelease();
    }

    async fetchLatestFirmwareFile() {
        const dfuUrl = `https://atrium.whimsicalraps.com/firmware/${this.firmwareFilename}`;
        const response = await fetch(dfuUrl);
        this.firmware = await response.arrayBuffer();
    }

    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // helper for versioning, returns true if element version > atrium version.
    isVersionGreater = (a, b) => {
      return a.localeCompare(b, undefined, { numeric: true }) === 1;
    };

    isVersionEqual = (a, b) => {
      return a.localeCompare(b, undefined, { numeric: true }) === 0;
    };

    disableDivContent(div) {
        const elements = div.querySelectorAll(
          "button, input, select, textarea"
        );

        elements.forEach(el => {
            if (!el.classList.contains('info-toggle')) {
                el.disabled = true;
            }
        });

        const divs = div.querySelectorAll("div");

        divs.forEach(div => {
            this.disableDivContent(div);
        })
    }
    enableDivContent(div) {
        const elements = div.querySelectorAll(
          "button, input, select, textarea"
        );

        elements.forEach(el => {
          el.disabled = false;
        });

        const divs = div.querySelectorAll("div");

        divs.forEach(div => {
            this.enableDivContent(div);
        })
    }

    _scrollToBottomOfDiv() {
      var objDiv = document.getElementById("firmwareTab");
      console.log("scrolling...");
      objDiv.scrollTop = objDiv.scrollHeight;
    }
}

var botanist = new AtriumManagerApp();
window.addEventListener('DOMContentLoaded', () => {
    if ('serial' in navigator) {
        window.app = botanist;
    } else {
        const ua = navigator.userAgent;
        console.log(ua);

        var browser = "this browser"
        if (ua.includes("Edg/")) browser = "Microsoft Edge";
        if (ua.includes("Chrome/")) browser = "Google Chrome";
        if (ua.includes("Firefox/")) browser = "Firefox";
        if (ua.includes("Safari/") && !ua.includes("Chrome/")) browser = "Safari";

        document.getElementById('splash-text').textContent = `Clerk requires a browser that supports WebUSB (${browser} does not). Chromium based browsers work well (eg: Brave, Opera, Chrome, Edge)`;
        document.getElementById('atriumConnectionBtn').disabled = true;
    }
});

