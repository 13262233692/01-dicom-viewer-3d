let Module = null;
let isWasmLoaded = false;
let currentGeneration = 0;
let cachedVolumeData = null;
let cachedWidth = 0;
let cachedHeight = 0;
let cachedDepth = 0;
let isComputing = false;

async function loadWasm() {
    if (isWasmLoaded) return Module;
    
    try {
        const moduleImport = await import('../dicom3d.js');
        Module = moduleImport.default;
        await Module.ready;
        isWasmLoaded = true;
        postMessage({ type: 'wasmLoaded' });
        return Module;
    } catch (error) {
        console.error('Failed to load WASM module:', error);
        postMessage({ type: 'error', message: 'Failed to load WASM module: ' + error.message });
        throw error;
    }
}

function storeVolumeData(data, width, height, depth) {
    cachedVolumeData = new Uint8Array(data);
    cachedWidth = width;
    cachedHeight = height;
    cachedDepth = depth;
}

function runMarchingCubes(isoValue, generation) {
    if (!Module) {
        throw new Error('Module not loaded');
    }
    
    if (!cachedVolumeData) {
        throw new Error('No volume data cached');
    }
    
    const dataPtr = Module._malloc(cachedVolumeData.length);
    
    if (dataPtr && dataPtr.buffer) {
        const view = new Uint8Array(dataPtr);
        view.set(cachedVolumeData);
    }
    
    const voxelCount = Module._parseDicomStream(
        dataPtr && dataPtr.buffer ? dataPtr.buffer : cachedVolumeData.buffer,
        cachedVolumeData.length,
        cachedWidth,
        cachedHeight,
        cachedDepth
    );
    
    if (generation !== currentGeneration) {
        Module._free(dataPtr);
        Module._freeResult();
        return null;
    }
    
    const triangleCount = Module._marchingCubes(isoValue);
    
    if (generation !== currentGeneration) {
        Module._free(dataPtr);
        Module._freeResult();
        return null;
    }
    
    const vertexCount = Module._getVertexCount();
    const normalCount = Module._getNormalCount();
    
    const verticesData = Module._getVertices();
    const normalsData = Module._getNormals();
    
    let verts, norms;
    
    if (verticesData && verticesData.buffer) {
        verts = new Float32Array(verticesData.buffer, verticesData.byteOffset, vertexCount);
        norms = new Float32Array(normalsData.buffer, normalsData.byteOffset, normalCount);
    } else {
        verts = verticesData;
        norms = normalsData;
    }
    
    const verticesCopy = new Float32Array(verts);
    const normalsCopy = new Float32Array(norms);
    
    Module._freeResult();
    Module._free(dataPtr);
    
    return {
        vertices: verticesCopy,
        normals: normalsCopy,
        triangleCount
    };
}

self.onmessage = async function(e) {
    const { type, data, width, height, depth, isoValue, generation } = e.data;
    
    switch (type) {
        case 'loadWasm':
            try {
                await loadWasm();
            } catch (error) {
                postMessage({ type: 'error', message: error.message });
            }
            break;
            
        case 'cacheVolume':
            try {
                storeVolumeData(data, width, height, depth);
                postMessage({ type: 'volumeCached' });
            } catch (error) {
                postMessage({ type: 'error', message: 'Failed to cache volume: ' + error.message });
            }
            break;
            
        case 'getHUVolume':
            try {
                if (!isWasmLoaded) {
                    await loadWasm();
                }
                
                if (!cachedVolumeData) {
                    throw new Error('No volume data cached');
                }
                
                const dataPtr = Module._malloc(cachedVolumeData.length);
                if (dataPtr && dataPtr.buffer) {
                    const view = new Uint8Array(dataPtr);
                    view.set(cachedVolumeData);
                }
                
                const bufferToUse = dataPtr && dataPtr.buffer ? dataPtr.buffer : cachedVolumeData.buffer;
                Module._parseDicomStream(
                    bufferToUse,
                    cachedVolumeData.length,
                    cachedWidth,
                    cachedHeight,
                    cachedDepth
                );
                
                const huDataRaw = Module._getHUData();
                const w = Module._getVolumeWidth();
                const h = Module._getVolumeHeight();
                const d = Module._getVolumeDepth();
                
                let huData;
                const total = w * h * d;
                if (huDataRaw && huDataRaw.buffer) {
                    huData = new Float32Array(huDataRaw.buffer, huDataRaw.byteOffset, total);
                } else {
                    huData = huDataRaw;
                }
                
                const huDataCopy = new Float32Array(huData);
                
                Module._freeVolume();
                Module._free(dataPtr);
                
                postMessage({
                    type: 'huVolumeReady',
                    huData: huDataCopy.buffer,
                    width: w,
                    height: h,
                    depth: d
                }, [huDataCopy.buffer]);
                
            } catch (error) {
                console.error('Failed to get HU volume:', error);
                postMessage({ type: 'error', message: 'Failed to get HU volume: ' + error.message });
            }
            break;
            
        case 'processVolume':
            try {
                if (!isWasmLoaded) {
                    await loadWasm();
                }
                
                if (generation !== undefined) {
                    currentGeneration = generation;
                }
                
                if (isComputing) {
                    currentGeneration = generation;
                    postMessage({ type: 'processingCancelled', generation });
                    return;
                }
                
                isComputing = true;
                postMessage({ type: 'processingStarted', generation });
                
                const result = runMarchingCubes(isoValue, generation);
                
                isComputing = false;
                
                if (result === null) {
                    postMessage({ type: 'processingCancelled', generation });
                    return;
                }
                
                if (generation !== currentGeneration) {
                    postMessage({ type: 'processingCancelled', generation });
                    return;
                }
                
                postMessage({
                    type: 'processingComplete',
                    vertices: result.vertices.buffer,
                    normals: result.normals.buffer,
                    triangleCount: result.triangleCount,
                    generation
                }, [result.vertices.buffer, result.normals.buffer]);
                
            } catch (error) {
                isComputing = false;
                console.error('Processing error:', error);
                postMessage({ type: 'error', message: error.message, generation });
            }
            break;
            
        default:
            console.log('Unknown message type:', type);
    }
};

loadWasm().catch(err => console.error('Initial module load failed:', err));
