var device = null;
(function() {
    'use strict';

    let serialPort = null;


    // async function readVersion(port) {
    //     const timeoutMs = 1000;
    //     const encoder = new TextEncoder();
    //     const decoder = new TextDecoder();

    //     const writer = port.writable.getWriter();
    //     await writer.write(encoder.encode("^^v\n"));
    //     writer.releaseLock();

    //     const reader = port.readable.getReader();

    //     let buffer = "";
    //     const start = Date.now();

    //     try {
    //         while (Date.now() - start < timeoutMs) {
    //             let lineBuffer = '';
    //             const { value, done } = await reader.read();
    //             if (done) break;
    //             if (value) {
    //                 lineBuffer += decoder.decode(value, { stream: true });
    //                 // match bc ^^version doesn't have newline.
    //                 const match = lineBuffer.match(/version\('([^']+)'\)/);
    //                 if (match) {
    //                     return match[1]; 
    //                 }
    //             }   
    //         }
    //         throw new Error("Timeout waiting for response");
    //     } finally {
    //         reader.releaseLock();
    //     }
    // }

    // async function getVersionThenEnterBootloader() {
    //     if (!("serial" in navigator)) {
    //         throw new Error("Web Serial API not supported");
    //     }

    //     const port = await navigator.serial.requestPort();
    //     await port.open({ baudRate: 115200 });

    //     await new Promise(r => setTimeout(r, 100));

    //     const version = await readVersion(port);
    //     document.querySelector("#deviceVersion").textContent = version;
    //     versionDiv.style.display = 'block';

    //     await new Promise(r => setTimeout(r, 100));

    //     const encoder = new TextEncoder();
    //     const writer = port.writable.getWriter();
    //     await writer.write(encoder.encode("^^b\n"));
    //     writer.releaseLock();

    //     await port.close();
    // }

    function hex4(n) {
        let s = n.toString(16)
        while (s.length < 4) {
            s = '0' + s;
        }
        return s;
    }

    function hexAddr8(n) {
        let s = n.toString(16)
        while (s.length < 8) {
            s = '0' + s;
        }
        return "0x" + s;
    }

    function niceSize(n) {
        const gigabyte = 1024 * 1024 * 1024;
        const megabyte = 1024 * 1024;
        const kilobyte = 1024;
        if (n >= gigabyte) {
            return n / gigabyte + "GiB";
        } else if (n >= megabyte) {
            return n / megabyte + "MiB";
        } else if (n >= kilobyte) {
            return n / kilobyte + "KiB";
        } else {
            return n + "B";
        }
    }

    function formatDFUSummary(device) {
        const vid = hex4(device.device_.vendorId);
        const pid = hex4(device.device_.productId);
        const name = device.device_.productName;

        let mode = "Unknown"
        if (device.settings.alternate.interfaceProtocol == 0x01) {
            mode = "Runtime";
        } else if (device.settings.alternate.interfaceProtocol == 0x02) {
            mode = "DFU";
        }

        const cfg = device.settings.configuration.configurationValue;
        const intf = device.settings["interface"].interfaceNumber;
        const alt = device.settings.alternate.alternateSetting;
        const serial = device.device_.serialNumber;
        let info = `${mode}: [${vid}:${pid}] cfg=${cfg}, intf=${intf}, alt=${alt}, name="${name}" serial="${serial}"`;
        return info;
    }

    function formatDFUInterfaceAlternate(settings) {
        let mode = "Unknown"
        if (settings.alternate.interfaceProtocol == 0x01) {
            mode = "Runtime";
        } else if (settings.alternate.interfaceProtocol == 0x02) {
            mode = "DFU";
        }

        const cfg = settings.configuration.configurationValue;
        const intf = settings["interface"].interfaceNumber;
        const alt = settings.alternate.alternateSetting;
        const name = (settings.name) ? settings.name : "UNKNOWN";

        return `${mode}: cfg=${cfg}, intf=${intf}, alt=${alt}, name="${name}"`;
    }

    async function fixInterfaceNames(device_, interfaces) {
        // Check if any interface names were not read correctly
        if (interfaces.some(intf => (intf.name == null))) {
            // Manually retrieve the interface name string descriptors
            let tempDevice = new dfu.Device(device_, interfaces[0]);
            await tempDevice.device_.open();
            await tempDevice.device_.selectConfiguration(1);
            let mapping = await tempDevice.readInterfaceNames();
            await tempDevice.close();

            for (let intf of interfaces) {
                if (intf.name === null) {
                    let configIndex = intf.configuration.configurationValue;
                    let intfNumber = intf["interface"].interfaceNumber;
                    let alt = intf.alternate.alternateSetting;
                    intf.name = mapping[configIndex][intfNumber][alt];
                }
            }
        }
    }

    function populateInterfaceList(form, device_, interfaces) {
        let old_choices = Array.from(form.getElementsByTagName("div"));
        for (let radio_div of old_choices) {
            form.removeChild(radio_div);
        }

        let button = form.getElementsByTagName("button")[0];

        for (let i=0; i < interfaces.length; i++) {
            let radio = document.createElement("input");
            radio.type = "radio";
            radio.name = "interfaceIndex";
            radio.value = i;
            radio.id = "interface" + i;
            radio.required = true;

            let label = document.createElement("label");
            label.textContent = formatDFUInterfaceAlternate(interfaces[i]);
            label.className = "radio"
            label.setAttribute("for", "interface" + i);

            let div = document.createElement("div");
            div.appendChild(radio);
            div.appendChild(label);
            form.insertBefore(div, button);
        }
    }

    function getDFUDescriptorProperties(device) {
        // Attempt to read the DFU functional descriptor
        // TODO: read the selected configuration's descriptor
        return device.readConfigurationDescriptor(0).then(
            data => {
                let configDesc = dfu.parseConfigurationDescriptor(data);
                let funcDesc = null;
                let configValue = device.settings.configuration.configurationValue;
                if (configDesc.bConfigurationValue == configValue) {
                    for (let desc of configDesc.descriptors) {
                        if (desc.bDescriptorType == 0x21 && desc.hasOwnProperty("bcdDFUVersion")) {
                            funcDesc = desc;
                            break;
                        }
                    }
                }

                if (funcDesc) {
                    return {
                        WillDetach:            ((funcDesc.bmAttributes & 0x08) != 0),
                        ManifestationTolerant: ((funcDesc.bmAttributes & 0x04) != 0),
                        CanUpload:             ((funcDesc.bmAttributes & 0x02) != 0),
                        CanDnload:             ((funcDesc.bmAttributes & 0x01) != 0),
                        TransferSize:          funcDesc.wTransferSize,
                        DetachTimeOut:         funcDesc.wDetachTimeOut,
                        DFUVersion:            funcDesc.bcdDFUVersion
                    };
                } else {
                    return {};
                }
            },
            error => {}
        );
    }

    // Current log div element to append to
    let logContext = null;

    function setLogContext(div) {
        logContext = div;
    };

    function clearLog(context) {
        if (typeof context === 'undefined') {
            context = logContext;
        }
        if (context) {
            context.innerHTML = "";
        }
    }

    function logDebug(msg) {
        console.log(msg);
    }

    function logInfo(msg) {
        if (logContext) {
            let info = document.createElement("p");
            info.className = "info";
            info.textContent = msg;
            logContext.appendChild(info);
        }
    }

    function logWarning(msg) {
        if (logContext) {
            let warning = document.createElement("p");
            warning.className = "warning";
            warning.textContent = msg;
            logContext.appendChild(warning);
        }
    }

    function logError(msg) {
        if (logContext) {
            let error = document.createElement("p");
            error.className = "error";
            error.textContent = msg;
            logContext.appendChild(error);
        }
    }

    function logProgress(done, total) {
        if (logContext) {
            let progressBar;
            if (logContext.lastChild.tagName.toLowerCase() == "progress") {
                progressBar = logContext.lastChild;
            }
            if (!progressBar) {
                progressBar = document.createElement("progress");
                logContext.appendChild(progressBar);
            }
            progressBar.value = done;
            if (typeof total !== 'undefined') {
                progressBar.max = total;
            }
        }
    }

    function resetState() {
        let connectButton = document.querySelector("#connect");
        let detachButton = document.querySelector("#detach");
        let downloadButton = document.querySelector("#downloadBtn");
        let uploadButton = document.querySelector("#upload");
        let statusDisplay = document.querySelector("#status");
        let infoDisplay = document.querySelector("#usbInfo");
        let dfuDisplay = document.querySelector("#dfuInfo");
        let interfaceDialog = document.querySelector("#interfaceDialog");
        let interfaceForm = document.querySelector("#interfaceForm");
        let interfaceSelectButton = document.querySelector("#selectInterface");
        let enterBootloaderButton = document.querySelector("#enterBootloader");
        let readyForUpdateButton = document.querySelector("#readyForUpdate");
        let readyForUpdateButtonDiv = document.querySelector("#readyButtonDiv");
        let updateToLatestButton = document.querySelector("#updateToLatestBtn");
        let updateFromFileButton = document.querySelector("#updateFromFileBtn");

        let updatePane = document.querySelector("#updatePane");

        let updateFromFileDiv = document.querySelector("#firmwareFileUploadDiv");
        updateFromFileDiv.style.display = 'none';
        let updatingFromFile = false;
        // let versionDiv = document.querySelector("#versionDiv");
        // readyForUpdateButton.disable = true;
        // readyForUpdateButtonDiv.style.display = 'none';
        updatePane.style.display = 'none';
        // versionDiv.style.display = 'none';
    }

    function dfuUtil() {
        let connectButton = document.querySelector("#connect");
        let detachButton = document.querySelector("#detach");
        let downloadButton = document.querySelector("#downloadBtn");
        let uploadButton = document.querySelector("#upload");
        let statusDisplay = document.querySelector("#status");
        let infoDisplay = document.querySelector("#usbInfo");
        let dfuDisplay = document.querySelector("#dfuInfo");
        let interfaceDialog = document.querySelector("#interfaceDialog");
        let interfaceForm = document.querySelector("#interfaceForm");
        let interfaceSelectButton = document.querySelector("#selectInterface");
        let enterBootloaderButton = document.querySelector("#enterBootloader");
        let readyForUpdateButton = document.querySelector("#readyForUpdate");
        let readyForUpdateButtonDiv = document.querySelector("#readyButtonDiv");
        let updateToLatestButton = document.querySelector("#updateToLatestBtn");
        let updateFromFileButton = document.querySelector("#updateFromFileBtn");

        let updatePane = document.querySelector("#updatePane");

        let updateFromFileDiv = document.querySelector("#firmwareFileUploadDiv");
        updateFromFileDiv.style.display = 'none';
        let updatingFromFile = false;
        // let versionDiv = document.querySelector("#versionDiv");
        // readyForUpdateButton.disable = true;
        // readyForUpdateButtonDiv.style.display = 'none';
        updatePane.style.display = 'none';
        // versionDiv.style.display = 'none';


        // enterBootloaderButton.addEventListener("click", async () => {
        //     try {
        //         statusDisplay.textContent = "";
        //         statusDisplay.textContent = "Switching to bootloader mode...";

        //         await getVersionThenEnterBootloader();
        //         statusDisplay.textContent = "Activated bootloader mode.";

        //         readyForUpdateButtonDiv.style.display = 'block';

        //         enterBootloaderButton.textContent = 'Connected!'
        //         enterBootloaderButton.disabled = true;
        //         readyForUpdateButton.disabled = false;
        //         readyForUpdateButtonDiv.style.display = 'block';
        //     } catch (error) {
        //         console.error(error);
        //         statusDisplay.textContent = "Serial error: " + error;
        //     }
        // });

        function updateFlow() {
            let filters = [ {vendorId: 1155, productId: 57105} ];
            if (botanist.atrium.isConnected) {
                botanist.atrium.writeLine("^^b");
                botanist.atrium.updating = true;
            }
            navigator.usb.requestDevice({ 'filters': filters }).then(
                async selectedDevice => {
                    let interfaces = dfu.findDeviceDfuInterfaces(selectedDevice);
                        await fixInterfaceNames(selectedDevice, interfaces);
                        device = await connect(new dfu.Device(selectedDevice, interfaces[0]));
                        beginDFU();
                }
            ).catch(error => {
                console.log(error);
            });
        }

        updateToLatestButton.addEventListener("click", updateFlow);

        downloadButton.addEventListener("click", function(event) {
            event.preventDefault();
            event.stopPropagation();
            updateFlow();
        });

        updateFromFileButton.addEventListener("click", function() {
            updatingFromFile = true;
            updatePane.style.display = 'block';
            updateFromFileDiv.style.display = 'block';

            // DFU
            downloadButton.disabled = false;
            firmwareFileField.disabled = false;
            // updateFlow();
        });

        // readyForUpdateButton.addEventListener("click", function() {
        //     if (device) {
        //         device.close().then(onDisconnect);
        //         device = null;
        //     } else {
        //         let filters = [ {vendorId: 1155, productId: 57105} ];
        //         botanist.atrium.writeLine("^^b");
        //         navigator.usb.requestDevice({ 'filters': filters }).then(
        //             async selectedDevice => {
        //                 let interfaces = dfu.findDeviceDfuInterfaces(selectedDevice);
        //                     await fixInterfaceNames(selectedDevice, interfaces);
        //                     device = await connect(new dfu.Device(selectedDevice, interfaces[0]));
        //             }
        //         ).catch(error => {
        //             console.log(error);
        //         });
        //     }
        // });

        let configForm = document.querySelector("#configForm");

        let transferSizeField = document.querySelector("#transferSize");
        let transferSize = parseInt(2048);
        let dfuseUploadSizeField = document.querySelector("#dfuseUploadSize");

        let firmwareFileField = document.querySelector("#firmwareFile");
        let firmwareFile = null;

        let downloadLog = document.querySelector("#downloadLog");
        let uploadLog = document.querySelector("#uploadLog");

        let manifestationTolerant = true;

        function onDisconnect(reason) {
            if (reason) {
                statusDisplay.textContent = reason;
            }

            downloadButton.disabled = true;
            firmwareFileField.disabled = true;
        }

        function onUnexpectedDisconnect(event) {
            if (device !== null && device.device_ !== null) {
                if (device.device_ === event.device) {
                    device.disconnected = true;
                    onDisconnect("Device disconnected");
                    device = null;
                }
            }
        }

        async function connect(device) {
            try {
                await device.open();
            } catch (error) {
                onDisconnect(error);
                throw error;
            }

            // Attempt to parse the DFU functional descriptor
            let desc = {};
            try {
                desc = await getDFUDescriptorProperties(device);
            } catch (error) {
                onDisconnect(error);
                throw error;
            }

            let memorySummary = "";
            if (desc && Object.keys(desc).length > 0) {
                device.properties = desc;
                let info = `WillDetach=${desc.WillDetach}, ManifestationTolerant=${desc.ManifestationTolerant}, CanUpload=${desc.CanUpload}, CanDnload=${desc.CanDnload}, TransferSize=${desc.TransferSize}, DetachTimeOut=${desc.DetachTimeOut}, Version=${hex4(desc.DFUVersion)}`;
                console.log(info);
                transferSize = desc.TransferSize;
                if (desc.CanDnload) {
                    manifestationTolerant = desc.ManifestationTolerant;
                }

                if (device.settings.alternate.interfaceProtocol == 0x02) {
                    if (!desc.CanUpload) {
                        uploadButton.disabled = true;
                        dfuseUploadSizeField.disabled = true;
                    }
                    if (!desc.CanDnload) {
                        dnloadButton.disabled = true;
                    }
                }

                if (desc.DFUVersion == 0x011a && device.settings.alternate.interfaceProtocol == 0x02) {
                    device = new dfuse.Device(device.device_, device.settings);
                    if (device.memoryInfo) {
                        let totalSize = 0;
                        for (let segment of device.memoryInfo.segments) {
                            totalSize += segment.end - segment.start;
                        }
                        memorySummary = `Selected memory region: ${device.memoryInfo.name} (${niceSize(totalSize)})`;
                        for (let segment of device.memoryInfo.segments) {
                            let properties = [];
                            if (segment.readable) {
                                properties.push("readable");
                            }
                            if (segment.erasable) {
                                properties.push("erasable");
                            }
                            if (segment.writable) {
                                properties.push("writable");
                            }
                            let propertySummary = properties.join(", ");
                            if (!propertySummary) {
                                propertySummary = "inaccessible";
                            }

                            memorySummary += `\n${hexAddr8(segment.start)}-${hexAddr8(segment.end-1)} (${propertySummary})`;
                        }
                    }
                }
            }

            // Bind logging methods
            device.logDebug = logDebug;
            device.logInfo = logInfo;
            device.logWarning = logWarning;
            device.logError = logError;
            device.logProgress = logProgress;

            // Clear logs
            clearLog(uploadLog);
            clearLog(downloadLog);

            // Display basic USB information
            // statusDisplay.textContent = 'Connected!';
            // updatePane.style.display = 'block';



            if (device.memoryInfo) {
                let segment = device.getFirstWritableSegment();
                if (segment) {
                    device.startAddress = segment.start;
                    const maxReadSize = device.getMaxReadSize(segment.start);
                }
            }

            return device;
        }

        firmwareFileField.addEventListener("change", function() {
            firmwareFile = null;
            if (firmwareFileField.files.length > 0) {
                let file = firmwareFileField.files[0];
                let reader = new FileReader();
                reader.onload = function() {
                    firmwareFile = reader.result;
                };
                reader.readAsArrayBuffer(file);
            }
        });

        async function beginDFU() {
            if (firmwareFile == null) {
                console.log("no firmware, using the botanist prebaked one...");
                firmwareFile = botanist.firmware;
            } else {
                console.log("using the firmware file provided");
            }
            // event.preventDefault();
            // event.stopPropagation();
            if (!configForm.checkValidity()) {
                configForm.reportValidity();
                return false;
            }

            if (device && firmwareFile != null) {
                setLogContext(downloadLog);
                clearLog(downloadLog);
                const beforeUnloadHandler = (event) => {
                  event.preventDefault(); 
                  event.returnValue = ''; 
                };

                window.addEventListener('beforeunload', beforeUnloadHandler);
                                
                try {
                    let status = await device.getStatus();
                    if (status.state == dfu.dfuERROR) {
                        await device.clearStatus();
                    }
                } catch (error) {
                    device.logWarning("Failed to clear status");
                }
                await device.do_download(transferSize, firmwareFile, manifestationTolerant).then(
                    () => {
                        window.removeEventListener('beforeunload', beforeUnloadHandler);
                        resetState();
                        logInfo("Done! Atrium is updated.");
                        logInfo("Please reconnect.");
                        setLogContext(null);
                        botanist.atrium.updating = false;
                        botanist._updateConnectionUI();
                        if (!manifestationTolerant) {
                            device.waitDisconnected(5000).then(
                                dev => {
                                    onDisconnect();
                                    device = null;
                                },
                                error => {
                                    // It didn't reset and disconnect for some reason...
                                    console.log("Device unexpectedly tolerated manifestation.");
                                }
                            );
                        }
                    },
                    error => {
                        logError(error);
                        setLogContext(null);
                    }
                )
            }

        }

        // downloadButton.addEventListener('click', async function(event) {
        //     if (firmwareFile == null) {
        //         console.log("no firmware, using the botanist prebaked one...");
        //         firmwareFile = botanist.firmware;
        //     } else {
        //         console.log("using the firmware file provided");
        //     }
        //     event.preventDefault();
        //     event.stopPropagation();
        //     if (!configForm.checkValidity()) {
        //         configForm.reportValidity();
        //         return false;
        //     }

        //     if (device && firmwareFile != null) {
        //         setLogContext(downloadLog);
        //         clearLog(downloadLog);
        //         const beforeUnloadHandler = (event) => {
        //           event.preventDefault(); 
        //           event.returnValue = ''; 
        //         };

        //         window.addEventListener('beforeunload', beforeUnloadHandler);
                                
        //         try {
        //             let status = await device.getStatus();
        //             if (status.state == dfu.dfuERROR) {
        //                 await device.clearStatus();
        //             }
        //         } catch (error) {
        //             device.logWarning("Failed to clear status");
        //         }
        //         await device.do_download(transferSize, firmwareFile, manifestationTolerant).then(
        //             () => {
        //                 window.removeEventListener('beforeunload', beforeUnloadHandler);
        //                 resetState();
        //                 logInfo("Done! Atrium is updated.");
        //                 logInfo("Please reconnect.");
        //                 setLogContext(null);
        //                 if (!manifestationTolerant) {
        //                     device.waitDisconnected(5000).then(
        //                         dev => {
        //                             onDisconnect();
        //                             device = null;
        //                         },
        //                         error => {
        //                             // It didn't reset and disconnect for some reason...
        //                             console.log("Device unexpectedly tolerated manifestation.");
        //                         }
        //                     );
        //                 }
        //             },
        //             error => {
        //                 logError(error);
        //                 setLogContext(null);
        //             }
        //         )
        //     }

        // });

        // Check if WebUSB is available
        if (typeof navigator.usb !== 'undefined') {
            navigator.usb.addEventListener("disconnect", onUnexpectedDisconnect);
        } else {
            statusDisplay.textContent = 'WebUSB not available.'
            connectButton.disabled = true;
        }
    
    }

    document.addEventListener('DOMContentLoaded', event => {dfuUtil()});
})();
