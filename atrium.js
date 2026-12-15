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
        this.updating = false;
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

            // todo: break into a separate function, where we flush the entire atrium output stream until we get ^^v...
            // shim: grab the version number before anything else.
            this.write("^^v\n");
            // let { value, done } = await this.reader.read();
            // this.write("^^v");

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
                if (done) break;
                if (value) {
                    console.log("got line from atrium: ", value);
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

        // Clerk manages Atrium through v1.3.2. v1.4.0+ is RISO's domain.
        this.CLERK_MAX_FIRMWARE_VERSION = "1.3.2";

        // updates
        this.enterBootloaderBtn = document.getElementById('enterBootloaderBtn');
        this.release = null;
        this._clerkReleasePromise = null;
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
            this.connectBtn.textContent = 'connected';
            this.connectBtn.classList.add('connected');
            if (document.getElementById('splash').classList.contains('active')) {
                this.switchTab('settingsTab');
            }
            this._checkVersioning();
        } else {
            this.connectBtn.classList.add('pulsing');
            this.atrium.version = "0.0.0";
            this._checkVersioning();

            if (this.atrium.updating) {
                this.connectBtn.textContent = 'atrium in update mode...';
            } else {
                this.connectBtn.textContent = 'connect';
            }
            this.connectBtn.classList.remove('connected');
            if (error) {
                console.warn('atrium connection error:', error);
            }
            this.connectedVersion.textContent = '';
        }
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
        const dfu_divs = document.querySelectorAll('div[data-preamble-version]');
        dfu_divs.forEach(div => {
            const version = div.getAttribute('data-preamble-version');
            if (!this.isVersionGreater("1.2.0", this.atrium.version)) {
                if (version == "default") {
                    div.style.display = 'none';
                } else {
                    div.style.display = '';
                }
            }
        });
        this.initRelease();

        const latestBtn = document.getElementById('updateToLatestBtn');
        const fromFileBtn = document.getElementById('updateFromFileBtn');
        const deviceBeyondClerk = this.atrium.isConnected
            && this.atrium.version !== "0.0.0"
            && this.isBeyondClerkFirmware(this.atrium.version);
        if (latestBtn) {
            latestBtn.disabled = deviceBeyondClerk;
        }
        if (fromFileBtn) {
            fromFileBtn.disabled = deviceBeyondClerk;
        }

        if (this.release != null && this.atrium.isConnected && !deviceBeyondClerk &&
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
            // Every ^^ command ends in a newline. v1.3.x reads the save slot
            // from the 4th byte of this packet without checking its length,
            // so a bare "^^s" picked up whatever the previous packet left
            // there: after ^^p5 or ^^s5 the settings were saved over patch 5.
            // v1.4.6+ ignores a command shorter than 4 bytes, so a bare
            // "^^s" / "^^w" does nothing there at all. "^^s\n" means the
            // Scroll on both.
            await this.atrium.write("^^s\n");
            await this.delay(200);
            await this.atrium.write(command);
            await this.delay(100);
            await this.atrium.write("^^w\n");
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
        await this.atrium.write(`^^p${presetNumber}\n`);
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
                await this.atrium.write("^^w\n"); // or ^^e to execute immediately.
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


    async fetchGithubJson(url) {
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

    _releaseTagVersion(release) {
        if (!release || !release.tag_name) return null;
        try {
            return this._stringToVersion(release.tag_name);
        } catch (error) {
            return null;
        }
    }

    _selectDfuAsset(release) {
        const dfus = (release.assets || []).filter(asset =>
            asset.name.toLowerCase().endsWith(".dfu")
        );
        return dfus.find(asset => /atrium_v/i.test(asset.name) && !/factory/i.test(asset.name))
            || dfus.find(asset => !/factory/i.test(asset.name))
            || dfus[0]
            || null;
    }

    // Newest GitHub release Clerk is allowed to offer: v1.3.2 or earlier.
    // `/releases/latest` would happily return v1.4.0+ if those tags land by mistake.
    async fetchClerkRelease() {
        const releases = await this.fetchGithubJson(
            "https://api.github.com/repos/whimsicalraps/atrium-firmware/releases?per_page=100"
        );
        const compatible = (Array.isArray(releases) ? releases : [])
            .filter(release => !release.draft)
            .map(release => {
                release.tag_version = this._releaseTagVersion(release);
                return release;
            })
            .filter(release => release.tag_version && !this.isBeyondClerkFirmware(release.tag_version))
            .sort((a, b) => this.compareVersionTriples(b.tag_version, a.tag_version));

        if (compatible.length > 0) {
            return compatible[0];
        }

        const fallback = await this.fetchGithubJson(
            "https://api.github.com/repos/whimsicalraps/atrium-firmware/releases/tags/v"
            + this.CLERK_MAX_FIRMWARE_VERSION
        );
        fallback.tag_version = this._releaseTagVersion(fallback);
        return fallback;
    }

    renderRelease() {
        const releaseNotesElement = document.getElementById("release-notes");
        if (!releaseNotesElement) return;

        if (!this.release) {
            releaseNotesElement.innerHTML = `
                <h2>firmware</h2>
                <p>Couldn't load a Clerk-compatible release (v${this.CLERK_MAX_FIRMWARE_VERSION} or earlier).</p>
            `;
            return;
        }

        var isLatest = this.atrium.version !== "0.0.0"
            && !this.isBeyondClerkFirmware(this.atrium.version)
            && this.isVersionEqual(this.atrium.version, this.release.tag_version);
        const title = `${this.release.name || this.release.tag_name}${isLatest ? " <span class='up-to-date'>[up to date!]</span>" : ""}`;

        releaseNotesElement.innerHTML = `
            <h2>${title}</h2>
            <pre style="white-space: pre-wrap;">${(this.release.body || "").split('\r')[0]}</pre>
            <br/><a href="${this.release.html_url}">view full release notes</a>
        `;
    }

    async initRelease() {
        if (!this._clerkReleasePromise) {
            this._clerkReleasePromise = this._loadClerkRelease();
        }
        try {
            await this._clerkReleasePromise;
        } catch (error) {
            console.error('Failed to load Clerk firmware release:', error);
            this._clerkReleasePromise = null;
        }
        this.renderRelease();
    }

    async _loadClerkRelease() {
        this.release = await this.fetchClerkRelease();
        if (!this.release || !this.release.tag_version) {
            throw new Error("no Clerk-compatible GitHub release");
        }
        if (this.isBeyondClerkFirmware(this.release.tag_version)) {
            this.release = null;
            throw new Error("GitHub release is newer than Clerk supports");
        }

        const asset = this._selectDfuAsset(this.release);
        this.firmwareFilename = asset && asset.name;
        if (!this.firmwareFilename) {
            throw new Error("no dfu asset on Clerk-compatible release");
        }

        const dfuUrl = `https://atrium.whimsicalraps.com/firmware/${this.firmwareFilename}`;
        const response = await fetch(dfuUrl);
        if (!response.ok) {
            throw new Error(`Failed to fetch DFU file: ${response.status} ${response.statusText}`);
        }
        this.firmware = await response.arrayBuffer();

        // Hosted file is the last accidental-publish backstop.
        if (typeof dfuse !== "undefined" && dfuse.extractFirmwareVersion) {
            const baked = dfuse.extractFirmwareVersion(this.firmware);
            if (baked && this.isBeyondClerkFirmware(baked)) {
                this.firmware = null;
                throw new Error(`hosted firmware ${baked} is newer than Clerk supports`);
            }
        }
    }

    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // helper for versioning, returns true if element version > atrium version.
    // if TRUE, then do not show the element. if FALSE, atrium version is greater or equal to the element version, so show it.
    isVersionGreater = (a, b) => {
      return a.localeCompare(b, undefined, { numeric: true }) === 1;
    };

    isVersionEqual = (a, b) => {
      return a.localeCompare(b, undefined, { numeric: true }) === 0;
    };

    parseVersionTriple(str) {
        const match = String(str || "").match(/(\d+)\.(\d+)\.(\d+)/);
        if (!match) return null;
        return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
    }

    compareVersionTriples(a, b) {
        const pa = this.parseVersionTriple(a);
        const pb = this.parseVersionTriple(b);
        if (!pa || !pb) return 0;
        if (pa.major !== pb.major) return pa.major - pb.major;
        if (pa.minor !== pb.minor) return pa.minor - pb.minor;
        return pa.patch - pb.patch;
    }

    isBeyondClerkFirmware(version) {
        return this.compareVersionTriples(version, this.CLERK_MAX_FIRMWARE_VERSION) > 0;
    }

    versionFromFilename(name) {
        if (!name) return null;
        const base = String(name).replace(/\.(dfu|bin)$/i, "");
        const match = base.match(/v(\d+\.\d+\.\d+\S*)/i);
        if (!match) return null;
        try {
            return this._stringToVersion(match[1]);
        } catch (error) {
            return match[1];
        }
    }

    clerkFirmwareRejectedMessage(version) {
        const shown = version ? ` (${version})` : "";
        return `Clerk only supports firmware through v${this.CLERK_MAX_FIRMWARE_VERSION}. This file${shown} cannot be loaded.`;
    }

    clerkUnsupportedDeviceMessage() {
        return `This Atrium is running firmware newer than v${this.CLERK_MAX_FIRMWARE_VERSION}. Clerk cannot update it.`;
    }

    clerkInstalledTooNewMessage(version) {
        return `This Atrium has firmware ${version} installed, which is newer than v${this.CLERK_MAX_FIRMWARE_VERSION}. `
            + `Clerk cannot update it, and nothing was changed. Use Foam to update it.`;
    }

    clerkNewPatchesMessage(slots) {
        return `This Atrium has patches saved by firmware newer than v${this.CLERK_MAX_FIRMWARE_VERSION} `
            + `(slot${slots.length > 1 ? "s" : ""} ${slots.join(", ")}). v${this.CLERK_MAX_FIRMWARE_VERSION} cannot read them, `
            + `so Clerk will not install it, and nothing was changed. Use Foam to update this Atrium.`;
    }

    rejectFirmwareIfTooNew(buffer, filename) {
        const fromBinary = (typeof dfuse !== "undefined" && dfuse.extractFirmwareVersion)
            ? dfuse.extractFirmwareVersion(buffer)
            : null;
        const fromName = this.versionFromFilename(filename);
        const versions = [fromBinary, fromName].filter(Boolean);
        const tooNew = versions.find(version => this.isBeyondClerkFirmware(version));
        if (tooNew) {
            return this.clerkFirmwareRejectedMessage(tooNew);
        }
        return null;
    }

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
        document.getElementById('splash-text').textContent = "please use a browser which supports serial and webusb!";
        document.getElementById('atriumConnectionBtn').disabled = true;
    }
});

