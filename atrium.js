// ripped from web-druid crow connection
class atriumConnection {
    constructor() {
        this.port = null;
        this.reader = null;
        this.writer = null;
        this.isConnected = false;
        this.readableStreamClosed = null;
        this.writableStreamClosed = null;
        this.onDataReceived = null;
        this.onConnectionChange = null;
        this.lineBuffer = ''; // Buffer for incomplete lines

        // Mirrors monome/druid's serial quirk workaround: when a write lands
        // exactly on a 64-byte boundary, append an extra newline.
        this._textEncoder = new TextEncoder();

        this.version = "0.0.0";
    }

    async connect() {
        try {
            this.port = await navigator.serial.requestPort({
                filters: [{ usbVendorId: 0xCAFE, usbProductId: 0x52A4 }]
            });

            await this.port.open({ 
                baudRate: 115200,
                dataBits: 8,
                stopBits: 1,
                parity: 'none',
                flowControl: 'none'
            });


            this.isConnected = true;

            const textDecoder = new TextDecoderStream();
            this.readableStreamClosed = this.port.readable.pipeTo(textDecoder.writable);
            this.reader = textDecoder.readable.getReader();

            const textEncoder = new TextEncoderStream();
            this.writableStreamClosed = textEncoder.readable.pipeTo(this.port.writable);
            this.writer = textEncoder.writable.getWriter();
            this.write("^^v");
            let { value, done } = await this.reader.read();

            // todo: break into a separate function, where we flush the entire atrium output stream until we get ^^v...
            // shim: grab the version number before anything else.
            this.write("^^v");
            // let { value, done } = await this.reader.read();
            // console.log("fetched val from atrium: ", value);

            // const start = value.indexOf("'") + 1;
            // const end = value.lastIndexOf("'");
            // let version = value.substring(start, end);
            // this.version = version.slice(1);  // cut the v character

            // console.log(this.version);

            this.startReading();

            if (this.onConnectionChange) {
                this.onConnectionChange(true);
            }

            return true;
        } catch (error) {
            console.error('Connection error:', error);
            if (this.onConnectionChange) {
                this.onConnectionChange(false, error.message);
            }
            return false;
        }
    }

    async startReading() {
        try {
            while (this.isConnected) {
                const { value, done } = await this.reader.read();
                console.log("done?", done);
                if (done) break;
                if (value) {
                    console.log("got line from atrium: ", value);
                }
                if (value && this.onDataReceived) {
                    console.log("more?");
                    console.log(this.lineBuffer);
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
                        console.log("newline");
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
                    this.onConnectionChange(false, 'device disconnected. please reconnect > ' );
                }
            }
        }
    }

    async write(data) {
        console.log(`writing ${data}`);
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


        // bindings
        this._bindTabEvents();
        this._bindSettingsChangeEvents();
        this._bindPresetEvents();
        this._bindConnectionEvents();
        this._bindSettingsEvents();
        this._bindFirmwareEvents();
        console.log("constructed");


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
        console.log(k, v);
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
            this.connectBtn.textContent = 'connected';
            this.connectBtn.classList.add('connected');
            this._checkVersioning();
        } else {
            this.connectBtn.textContent = 'connect';
            this.connectBtn.classList.remove('connected');
            if (error) {
                console.warn('atrium connection error:', error);
            }
            this.connectedVersion.textContent = '';
            this._checkVersioning();
        }
    }

    _checkVersioning() {
        // todo: figure out datamodel for sending stuff to atrium per version?
        // preset checking...
        if (!this.isVersionGreater("1.1.0", this.atrium.version)) {
            this.atrium.writeLine("gget()");
        }
        const divs = document.querySelectorAll("div[data-version]");
        divs.forEach(div => {
          const divVersion = div.getAttribute("data-version");

          console.log("version: ", this.atrium.version);

          if (this.isVersionGreater(divVersion, this.atrium.version)) {
            this.disableDivContent(div);
          } else {
            this.enableDivContent(div);
          }
        });
        if (this.atrium.isConnected && this.atrium.version != "0.0.0") {
            this.connectedVersion.textContent = `current version: ${this.atrium.version}`;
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
            console.log('Settings sent to device:', command);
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
        console.log("handling data: ", data);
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
                        `preset_${presetNumber}.lua`,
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
                    console.log("has version");
                    const start = line.indexOf("'") + 1;
                    const end = line.lastIndexOf("'");
                    let version = line.substring(start, end);
                    this.atrium.version = version.slice(1);  // slice off v
                    console.log(version.slice(1));
                    console.log(this.atrium.version);
                    this._checkVersioning();
                }
            }
            return;
        }
    }

    _setSettingsOnConnect(settings) {
        console.log(settings);
        for (const [k, v] of Object.entries(settings)) {
          console.log(`${k}: ${v}`);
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

    // upload...
    _handlePresetFileSelected() {
        const file = this.presetFileInput.files[0];
        if (!file || !this.pendingUploadPreset) return;

        const reader = new FileReader();

        reader.onload = async () => {
            const text = reader.result;

            try {
                // TODO: get byte size and send to atrium?
                const lines = text.split(/\r?\n/);
                // ^^sc for scroll, ^^s1 .. ^^s5 for presets 1 to 5, ^^s0 for template.
                await this.atrium.write(`^^s${this.pendingUploadPreset}\n`);
                await this.delay(200);
                for (const line of lines) {
                    console.log(`line: ${line}`);
                    await this.atrium.writeLine(line);
                    await this.delay(1);
                }
                await this.delay(100);
                // TODO: preset staging?
                await this.atrium.write("^^w"); // or ^^e to execute immediately.
                console.log(
                    `uploaded preset ${this.pendingUploadPreset}`,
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

    _bindFirmwareEvents() {
        // this.enterBootloaderBtn.addEventListener('click', async () => {
        //     if (this.atrium.isConnected) {
        //         let readyForUpdateButton = document.querySelector("#readyForUpdate");
        //         let readyForUpdateButtonDiv = document.querySelector("#readyButtonDiv");
        //         readyForUpdateButton.disabled = false;
        //         readyForUpdateButtonDiv.style.display = 'block';
        //         await this.atrium.write("^^b");
        //     } else {
        //         return;
        //     }
        // });    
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

        if (releaseNotesElement) {
            // todo: make a class for this.
            releaseNotesElement.innerHTML = `
                <h2>${this.release.name || this.release.tag_name}</h2>
                <p>Version: ${this.release.tag_name}</p>
                <hr>
                <pre style="white-space: pre-wrap;">${this.release.body.split('\r')[0]}</pre>
            `;
        }
    }


    // todo: error check
    async initRelease() {
        this.release = await this.fetchLatestRelease();
        this.firmwareFilename = this.release.assets.find(asset =>
            asset.name.toLowerCase().endsWith(".dfu")
        ).name;
        console.log(this.firmwareFilename);
        // TODO: point to whimsical server, and insert the dfu filename that we grab from the asset
        // const dfuUrl = `https://atrium.whimsicalraps.com/firmware/${this.firmwareFilename}`;
        const dfuUrl = "http://localhost:8000/atrium_v1.1.0b1.dfu"
        const response = await fetch(dfuUrl);

        if (!response.ok) {
          throw new Error(`Failed to fetch DFU file: ${response.status} ${response.statusText}`);
        }

        // todo: fetch this ONLY if they nav to the firmware page and only if they actually need to go to the new version.
        this.firmware = await response.arrayBuffer();

        console.log(`DFU file loaded: ${this.firmware.byteLength} bytes`);

        this.renderRelease();
    }

    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // helper for versioning, returns true if element version > atrium version.
    // if TRUE, then do not show the element. if FALSE, atrium version is greater or equal to the element version, so show it.
    isVersionGreater = (a, b) => {
      return a.localeCompare(b, undefined, { numeric: true }) === 1;
    };

    disableDivContent(div) {
        const elements = div.querySelectorAll(
          "button, input, select, textarea"
        );

        elements.forEach(el => {
          el.disabled = true;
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
}

var botanist = new AtriumManagerApp();
window.addEventListener('DOMContentLoaded', () => {
  window.app = botanist;
});

