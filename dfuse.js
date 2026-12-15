/* dfu.js must be included before dfuse.js */

var dfuse = {};

(function() {
    'use strict';

    dfuse.GET_COMMANDS = 0x00;
    dfuse.SET_ADDRESS = 0x21;
    dfuse.ERASE_SECTOR = 0x41;

    dfuse.Device = function(device, settings) {
        dfu.Device.call(this, device, settings);
        this.memoryInfo = null;
        this.startAddress = NaN;
        if (settings.name) {
            this.memoryInfo = dfuse.parseMemoryDescriptor(settings.name);
        }
    }

    dfuse.Device.prototype = Object.create(dfu.Device.prototype);
    dfuse.Device.prototype.constructor = dfuse.Device;

    dfuse.parseMemoryDescriptor = function(desc) {
        const nameEndIndex = desc.indexOf("/");
        if (!desc.startsWith("@") || nameEndIndex == -1) {
            throw `Not a DfuSe memory descriptor: "${desc}"`;
        }

        const name = desc.substring(1, nameEndIndex).trim();
        const segmentString = desc.substring(nameEndIndex);

        const segmentRegex = /\/(0x[0-9A-Fa-f]+)\/([^/]+)/g;
        const sectorRegex = /(\d+)\*(\d+)([KMB])([a-g])/i;

        const multipliers = { B:1, K:1024, M:1024*1024 };

        let segments = [];
        let seg;
        while ((seg = segmentRegex.exec(segmentString))) {
            let startAddress = parseInt(seg[1], 16);
            const entries = seg[2].split(",");
            for (const entry of entries) {
                const m = sectorRegex.exec(entry.trim());
                if (!m) continue;
                console.log(m[1],m[2],m[3],m[4]);
                const sectorCount = parseInt(m[1], 10);
                const sectorSize = parseInt(m[2], 10) * multipliers[m[3]];
                const properties = m[4].charCodeAt(0) - 'a'.charCodeAt(0) + 1;
                let segment = {
                    start: startAddress,
                    sectorSize: sectorSize,
                    end: startAddress + sectorCount * sectorSize,
                    readable: (properties & 0x1) != 0,
                    erasable: (properties & 0x2) != 0,
                    writable: (properties & 0x4) != 0
                };
                segments.push(segment);
                startAddress += sectorCount * sectorSize;
            }
        }

        return {"name": name, "segments": segments};
    };

    dfuse.Device.prototype.dfuseCommand = async function(command, param, len) {
        if (typeof param === 'undefined' && typeof len === 'undefined') {
            param = 0x00;
            len = 1;
        }

        const commandNames = {
            0x00: "GET_COMMANDS",
            0x21: "SET_ADDRESS",
            0x41: "ERASE_SECTOR"
        };

        let payload = new ArrayBuffer(len + 1);
        let view = new DataView(payload);
        view.setUint8(0, command);
        if (len == 1) {
            view.setUint8(1, param);
        } else if (len == 4) {
            view.setUint32(1, param, true);
        } else {
            throw "Don't know how to handle data of len " + len;
        }

        try {
            await this.download(payload, 0);
        } catch (error) {
            throw "Error during special DfuSe command " + commandNames[command] + ":" + error;
        }

        let status = await this.poll_until(state => (state != dfu.dfuDNBUSY));
        if (status.status != dfu.STATUS_OK) {
            throw "Special DfuSe command " + commandName + " failed";
        }
    };

    dfuse.Device.prototype.getSegment = function(addr) {
        if (!this.memoryInfo || ! this.memoryInfo.segments) {
            throw "No memory map information available";
        }

        for (let segment of this.memoryInfo.segments) {
            if (segment.start <= addr && addr < segment.end) {
                return segment;
            }
        }

        return null;
    };

    dfuse.Device.prototype.getSectorStart = function(addr, segment) {
        if (typeof segment === 'undefined') {
            segment = this.getSegment(addr);
        }

        if (!segment) {
            throw `Address ${addr.toString(16)} outside of memory map`;
        }

        const sectorIndex = Math.floor((addr - segment.start)/segment.sectorSize);
        return segment.start + sectorIndex * segment.sectorSize;
    };

    dfuse.Device.prototype.getSectorEnd = function(addr, segment) {
        if (typeof segment === 'undefined') {
            segment = this.getSegment(addr);
        }

        if (!segment) {
            throw `Address ${addr.toString(16)} outside of memory map`;
        }

        const sectorIndex = Math.floor((addr - segment.start)/segment.sectorSize);
        return segment.start + (sectorIndex + 1) * segment.sectorSize;
    };

    dfuse.Device.prototype.getFirstWritableSegment = function() {
        if (!this.memoryInfo || ! this.memoryInfo.segments) {
            throw "No memory map information available";
        }

        for (let segment of this.memoryInfo.segments) {
            if (segment.writable) {
                return segment;
            }
        }

        return null;
    };

    dfuse.Device.prototype.getMaxReadSize = function(startAddr) {
        if (!this.memoryInfo || ! this.memoryInfo.segments) {
            throw "No memory map information available";
        }

        let numBytes = 0;
        for (let segment of this.memoryInfo.segments) {
            if (segment.start <= startAddr && startAddr < segment.end) {
                // Found the first segment the read starts in
                if (segment.readable) {
                    numBytes += segment.end - startAddr;
                } else {
                    return 0;
                }
            } else if (segment.start == startAddr + numBytes) {
                // Include a contiguous segment
                if (segment.readable) {
                    numBytes += (segment.end - segment.start);
                } else {
                    break;
                }
            }
        }

        return numBytes;
    };

    dfuse.Device.prototype.erase = async function(startAddr, length) {
        console.log("ERASE______");
        let segment = this.getSegment(startAddr);
        console.log(segment);
        let addr = this.getSectorStart(startAddr, segment);
        const endAddr = this.getSectorEnd(startAddr + length - 1);
        // this.logInfo(`STARTING ERASE: ${length} from ${startAddr.toString(16)} to ${endAddr.toString(16)}`)
        console.log(`STARTING ERASE: ${length} from ${startAddr.toString(16)} to ${endAddr.toString(16)}`)

        let bytesErased = 0;
        const bytesToErase = endAddr - addr;
        // if (bytesToErase > 0) {
        //     this.logProgress(bytesErased, bytesToErase);
        // }

        while (addr < endAddr) {
            if (segment.end <= addr) {
                segment = this.getSegment(addr);
            }
            if (!segment.erasable) {
                // Skip over the non-erasable section
                console.log("SKIP")
                bytesErased = Math.min(bytesErased + segment.end - addr, bytesToErase);
                addr = segment.end;
                // this.logProgress(bytesErased, bytesToErase);
                continue;
            }
            const sectorIndex = Math.floor((addr - segment.start)/segment.sectorSize);
            const sectorAddr = segment.start + sectorIndex * segment.sectorSize;
            // this.logInfo(`Erasing ${segment.sectorSize}B at 0x${sectorAddr.toString(16)}`);
            console.log(`Erasing ${segment.sectorSize}B at 0x${sectorAddr.toString(16)}`);

            await this.dfuseCommand(dfuse.ERASE_SECTOR, sectorAddr, 4);
            addr = sectorAddr + segment.sectorSize;
            bytesErased += segment.sectorSize;
            // this.logProgress(bytesErased, bytesToErase);
        }
    };

    // cribbed from the pydfu implementation
    // could do with some better error checking!!
    function parseDfuFile(buffer) {
        const dataView = new DataView(buffer);
        const bytes = new Uint8Array(buffer);

        let offset = 0;
        // helper methods to read and move through the buffer at the same time.
        const readUInt8  = () => dataView.getUint8(offset++);
        const readUInt16 = () => { const v = dataView.getUint16(offset, true); offset += 2; return v; };
        const readUInt32 = () => { const v = dataView.getUint32(offset, true); offset += 4; return v; };
        const readString = (len) => {
            const slice = bytes.slice(offset, offset + len);
            offset += len;
            const str = new TextDecoder("utf-8").decode(slice);
            return str.split("\0", 1)[0];
        };

        // dfu prefix
        //   5s  char[5]     signature   "DfuSe"
        //   B   uint8_t     version     1
        //   I   uint32_t    size        Size of the DFU file (not including suffix)
        //   B   uint8_t     targets     Number of targets
        const signature = readString(5);
        const version = readUInt8();
        const size = readUInt32();
        const targets = readUInt8();

        if (signature !== "DfuSe") {
            console.log("not a dfuse file...?");
            return null;
        }

        const elements = [];

        for (let targetIdx = 0; targetIdx < targets; targetIdx++) {
            // image prefix
            //   6s      char[6]     signature   "Target"
            //   B       uint8_t     altsetting
            //   I       uint32_t    named       bool indicating if a name was used
            //   255s    char[255]   name        name of the target
            //   I       uint32_t    size        size of image (not incl prefix)
            //   I       uint32_t    elements    Number of elements in the image        
            const imgSig = readString(6);
            const altSetting = readUInt8();
            const named = readUInt32();
            const name =  (named == 1) ? readString(255) : ""; // ??????maybe we should still read if there's no name...?
            const targetSize = readUInt32();
            const targetElements = readUInt32();

            if (imgSig !== "Target") {
                console.log("not a target...?");
                return null;
            }

            const targetStart = offset;
            const targetEnd = offset + targetSize;
            let targetOffset = 0;

            for (let elemIdx = 0; elemIdx < targetElements; elemIdx++) {
                // decode target prefix
                // both address and size are uint32_t
                const addr = new DataView(buffer, targetStart + targetOffset, 4).getUint32(0, true);
                const size = new DataView(buffer, targetStart + targetOffset + 4, 4).getUint32(0, true);
                targetOffset += 8;

                const data = bytes.slice(targetStart + targetOffset, targetStart + targetOffset + size);
                targetOffset += size;

                elements.push({ num: elemIdx, addr, size, data });
            }

            offset = targetEnd;
        }
        return elements;
    }

    dfuse.parseDfuFile = parseDfuFile;

    // Atrium writes Firmware_version_t { magic 0xC001CAFE, git_version[32] }
    // at a fixed flash address. See firmware/system/M7/STM32H745ZITX_FLASH.ld
    const FIRMWARE_VERSION_MAGIC = 0xC001CAFE;
    const FIRMWARE_VERSION_ADDRESS = 0x0809FFC0;

    function readVersionAt(bytes, offset) {
        if (offset < 0 || offset + 36 > bytes.length) return null;
        const magic = bytes[offset]
            | (bytes[offset + 1] << 8)
            | (bytes[offset + 2] << 16)
            | (bytes[offset + 3] << 24);
        if ((magic >>> 0) !== FIRMWARE_VERSION_MAGIC) return null;
        const str = new TextDecoder("ascii")
            .decode(bytes.subarray(offset + 4, offset + 36))
            .split("\0", 1)[0]
            .trim();
        if (!/\d+\.\d+\.\d+/.test(str)) return null;
        return str;
    }

    function scanVersionMagic(bytes) {
        for (let i = 0; i + 36 <= bytes.length; i++) {
            if (bytes[i] === 0xFE && bytes[i + 1] === 0xCA
                && bytes[i + 2] === 0x01 && bytes[i + 3] === 0xC0) {
                const version = readVersionAt(bytes, i);
                if (version) return version;
            }
        }
        return null;
    }

    dfuse.extractFirmwareVersion = function(buffer) {
        if (!buffer) return null;
        const elements = parseDfuFile(buffer);
        if (elements && elements.length) {
            for (const elem of elements) {
                if (elem.addr <= FIRMWARE_VERSION_ADDRESS
                    && (elem.addr + elem.size) >= (FIRMWARE_VERSION_ADDRESS + 36)) {
                    const version = readVersionAt(elem.data, FIRMWARE_VERSION_ADDRESS - elem.addr);
                    if (version) return version;
                }
            }
            for (const elem of elements) {
                const version = scanVersionMagic(elem.data);
                if (version) return version;
            }
        }
        return scanVersionMagic(new Uint8Array(buffer));
    };

    // Reads `length` bytes of flash at `address` with a DfuSe UPLOAD. Both the
    // Atrium bootloader and the ST ROM bootloader serve reads. Returns a
    // Uint8Array, or null if the read failed for any reason (the caller decides
    // what an unreadable answer means).
    dfuse.Device.prototype.readFlash = async function(address, length) {
        try {
            let state = await this.getState();
            if (state != dfu.dfuIDLE) {
                await this.abortToIdle();
            }
            await this.dfuseCommand(dfuse.SET_ADDRESS, address, 4);
            await this.abortToIdle();
            // block 2 reads from exactly the SET_ADDRESS pointer
            const view = await this.upload(length, 2);
            await this.abortToIdle();
            if (!view || view.byteLength < length) return null;
            return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
        } catch (error) {
            console.log(`could not read 0x${address.toString(16)}: ${error}`);
            try { await this.abortToIdle(); } catch (_) {}
            return null;
        }
    };

    // The six patch slots. A page saved by v1.4+ firmware holds an ATPB container
    // header at page + 0x40 (gazette contracts/patchbin/pageimage.lua). v1.3.2
    // cannot read those, so flashing it over them leaves the instrument looking
    // like it has no patches, and blocks Foam's update until it is factory reset.
    const PATCH_SLOT_BASE = 0x08140000;
    const PATCH_SLOT_STRIDE = 0x20000;
    const PATCH_SLOT_COUNT = 6;
    const ATPB_HEADER_OFFSET = 0x40;
    const ATPB_MAGIC = [0x41, 0x54, 0x50, 0x42]; // "ATPB"

    // Returns null when Clerk may flash, or the reason it must not. Checked on
    // the instrument itself, so it holds even when Clerk never heard ^^version
    // (the instrument was already in its bootloader, or the reply was lost).
    // A failed read does not block: older units may not serve one, and they are
    // exactly the units Clerk is for.
    dfuse.Device.prototype.clerkFlashRefusal = async function() {
        const installed = await this.readFlash(FIRMWARE_VERSION_ADDRESS, 36);
        const installedVersion = installed ? readVersionAt(installed, 0) : null;
        if (installedVersion && typeof botanist !== "undefined"
            && botanist.isBeyondClerkFirmware(installedVersion)) {
            return botanist.clerkInstalledTooNewMessage(installedVersion);
        }
        const atpbSlots = [];
        for (let slot = 0; slot < PATCH_SLOT_COUNT; slot++) {
            const head = await this.readFlash(
                PATCH_SLOT_BASE + slot * PATCH_SLOT_STRIDE + ATPB_HEADER_OFFSET, 4);
            if (head && ATPB_MAGIC.every((b, i) => head[i] === b)) {
                atpbSlots.push(slot);
            }
        }
        if (atpbSlots.length > 0 && typeof botanist !== "undefined") {
            return botanist.clerkNewPatchesMessage(atpbSlots);
        }
        return null;
    };

dfuse.Device.prototype.do_download = async function(xfer_size, data, manifestationTolerant, modernBootloader) {
    if (!this.memoryInfo || !this.memoryInfo.segments) {
        throw "No memory map available";
    }

    var elements = parseDfuFile(data);
    if (!elements || elements.length === 0) {
        throw "No elements found in DFU file";
    }

    const fileVersion = dfuse.extractFirmwareVersion(data);
    if (fileVersion && typeof botanist !== "undefined"
        && botanist.isBeyondClerkFirmware(fileVersion)) {
        throw botanist.clerkFirmwareRejectedMessage(fileVersion);
    }

    // Before anything is erased: never put Clerk's firmware over an instrument
    // that already has v1.4+ firmware or v1.4+ patches on it.
    const refusal = await this.clerkFlashRefusal();
    if (refusal) {
        throw refusal;
    }

    // check if the provided firmware file matches the modernBootloader flag
    // if 1: this is a modern atrium with on-board bootloader. in this case we *don't* update the bootloader
    // else: update the full program space for M7 flash bank.
    // this way, we can ship a single binary containing the bootloader, but ignore it if already onboard.

    console.log(elements);
    console.log(`analyzing file containing ${elements.length} elements.`);

    // check for old-style firmware. disallow it if we're connected to the modernBootloader
    const base_page = elements.filter((elem) => elem.addr === 0x08000000);
    if(modernBootloader == true){
        if(base_page.size > 0x20000){ // the base_page is larger than 1 flash page
            // the firmware is built for *old* pre-bootloader atrium, but we're running from the new bootloader
            console.log("attempting to upload an old-style firmware. please use a newer firmware v1.2.0+");
            throw "Old firmware detected. Hold CLEAR on Atrium for 3seconds, then retry. Or use a newer firmware v1.2.0+!"
        } else {
            // small firmware at 0x08000000 so assume it is the bootloader
            // first confirm that there is a dfu page at 0x08020000
            const main_fw = elements.filter((elem) => elem.addr === 0x08020000);
            if(main_fw.length === 1){ // firmware is present
                // drop the bootloader from the elements, and proceed with the rest
                elements = elements.filter((elem) => elem.addr != 0x08000000);
                console.log("dropping bootloader element as it is already present on device.");
                // HAPPY PATH
            } else {
                console.log("no modern firmware detected in dfu file.")
                throw "no modern firmware detected in dfu file."
            }
        }
    }
    console.log(`confirming file containing ${elements.length} elements.`);
    console.log(elements);

    this.logInfo("Updating... -- Do not disconnect Atrium! Stay on this tab!");
    var objDiv = document.getElementById("firmwareTab");
    objDiv.scrollIntoView(false);

    const expected_size = elements.reduce((accumulator, element) => accumulator + element.size, 0);
    const progressBarMax = expected_size * 2;
    let progress = 0;
    // this.logInfo("Erasing memory");
    console.log("erasing memory...");

    var elementIdx = 0;
    var halfway = progressBarMax/2;
    this.logProgress(0, progressBarMax);

    objDiv.scrollIntoView(false);
    for (const elem of elements) {
        progress += halfway/elements.length;
        this.logProgress(progress, progressBarMax);
        const segment = this.getSegment(elem.addr);
        console.log(`erasing segment at ${segment}`)
        if (!segment) {
            console.error(`Element address 0x${elem.addr.toString(16)} outside of memory map bounds`); // should never happen!
            continue;
        }
        await this.erase(elem.addr, elem.size);
        // this.logInfo(`Erased region at 0x${elem.addr.toString(16)}, size ${elem.size}`);
        console.log(`Erased region at 0x${elem.addr.toString(16)}, size ${elem.size}`);
    }

    // this.logInfo("Copying data from browser to Atrium");
    console.log("copying data from browser to atrium");

    let bytes_sent_total = 0;


    for (const elem of elements) {
        const startAddress = elem.addr;
        const elementData = elem.data;
        const elementSize = elem.size;

        // this.logInfo(`Writing element ${elem.num}: address=0x${startAddress.toString(16)}, size=${elementSize}`);
        console.log(`Writing element ${elem.num}: address=0x${startAddress.toString(16)}, size=${elementSize}`);

        let address = startAddress;
        let bytes_sent = 0;

        while (bytes_sent < elementSize) {
            const bytes_left = elementSize - bytes_sent;
            const chunk_size = Math.min(bytes_left, xfer_size);

            let bytes_written = 0;
            let dfu_status;
            try {
                await this.dfuseCommand(dfuse.SET_ADDRESS, address, 4);
                // this.logDebug(`Set address to 0x${address.toString(16)}`);
                console.log(`Set address to 0x${address.toString(16)}`)
                bytes_written = await this.download(
                    elementData.slice(bytes_sent, bytes_sent + chunk_size),
                    2
                );
                dfu_status = await this.poll_until_idle(dfu.dfuDNLOAD_IDLE);

                if (dfu_status.status != dfu.STATUS_OK) {
                    throw `DFU DOWNLOAD failed state=${dfu_status.state}, status=${dfu_status.status}`;
                }

                // this.logDebug(`Wrote ${bytes_written} bytes at 0x${address.toString(16)}`);
                console.log(`Wrote ${bytes_written} bytes at 0x${address.toString(16)}`);
                bytes_sent += bytes_written;
                bytes_sent_total += bytes_written;
                progress += bytes_written;
                address += chunk_size;

                // this.logProgress(bytes_sent_total, expected_size);
                this.logProgress(progress, progressBarMax);

            } catch (error) {
                throw `Error during DfuSe download (element ${elem.num}): ${error}`;
            }
        }
        // this.logInfo(`element ${elem.num} done (${bytes_sent} bytes)`);
        console.log(`element ${elem.num} done (${bytes_sent} bytes)`);

    }

    // this.logInfo(`${elements.length} elements written (${bytes_sent_total} bytes total)`);
    console.log(`${elements.length} elements written (${bytes_sent_total} bytes total)`);

    // this.logInfo("Manifesting new firmware");
    console.log("Manifesting new firmware");

    try {
        await this.dfuseCommand(dfuse.SET_ADDRESS, elements[0].addr, 4);
        await this.download(new ArrayBuffer(), 0);
    } catch (error) {
        throw "Error during DfuSe manifestation: " + error;
    }

    try {
        await this.poll_until(state => (state == dfu.dfuMANIFEST));
    } catch (error) {
        // mute ControlTransferIn error, since it always fires even if the upload was successful unfortunately.
        if (!error.includes("ControlTransferIn")) {
            this.logError(error);
        }
    }
};

    dfuse.Device.prototype.do_upload = async function(xfer_size, max_size) {
        let startAddress = this.startAddress;
        if (isNaN(startAddress)) {
            startAddress = this.memoryInfo.segments[0].start;
            this.logWarning("Using inferred start address 0x" + startAddress.toString(16));
        } else if (this.getSegment(startAddress) === null) {
            this.logWarning(`Start address 0x${startAddress.toString(16)} outside of memory map bounds`);
        }

        this.logInfo(`Reading up to 0x${max_size.toString(16)} bytes starting at 0x${startAddress.toString(16)}`);
        let state = await this.getState();
        if (state != dfu.dfuIDLE) {
            await this.abortToIdle();
        }
        await this.dfuseCommand(dfuse.SET_ADDRESS, startAddress, 4);
        await this.abortToIdle();

        // DfuSe encodes the read address based on the transfer size,
        // the block number - 2, and the SET_ADDRESS pointer.
        return await dfu.Device.prototype.do_upload.call(this, xfer_size, max_size, 2);
    }
})();
