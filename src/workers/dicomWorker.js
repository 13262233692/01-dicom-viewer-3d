let Module = null;
let isWasmLoaded = false;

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

function runMarchingCubes(volumeData, width, height, depth, isoValue) {
    if (!Module) {
        throw new Error('Module not loaded');
    }
    
    const dataPtr = Module._malloc(volumeData.length);
    
    if (dataPtr && dataPtr.buffer) {
        const view = new Uint8Array(dataPtr);
        view.set(new Uint8Array(volumeData));
    }
    
    const voxelCount = Module._parseDicomStream(
        dataPtr && dataPtr.buffer ? dataPtr.buffer : volumeData, 
        volumeData.length, 
        width, 
        height, 
        depth
    );
    console.log(`Parsed ${voxelCount} voxels`);
    
    const triangleCount = Module._marchingCubes(isoValue);
    console.log(`Generated ${triangleCount} triangles`);
    
    const vertexCount = Module._getVertexCount();
    const normalCount = Module._getNormalCount();
    
    const verticesData = Module._getVertices();
    const normalsData = Module._getNormals();
    
    let vertices, normals;
    
    if (verticesData && verticesData.buffer) {
        vertices = new Float32Array(verticesData.buffer, verticesData.byteOffset, vertexCount);
        normals = new Float32Array(normalsData.buffer, normalsData.byteOffset, normalCount);
    } else {
        vertices = verticesData;
        normals = normalsData;
    }
    
    const verticesCopy = new Float32Array(vertices);
    const normalsCopy = new Float32Array(normals);
    
    Module._free(dataPtr);
    
    return {
        vertices: verticesCopy,
        normals: normalsCopy,
        triangleCount
    };
}

self.onmessage = async function(e) {
    const { type, data, width, height, depth, isoValue } = e.data;
    
    switch (type) {
        case 'loadWasm':
            try {
                await loadWasm();
            } catch (error) {
                postMessage({ type: 'error', message: error.message });
            }
            break;
            
        case 'processVolume':
            try {
                if (!isWasmLoaded) {
                    await loadWasm();
                }
                
                postMessage({ type: 'processingStarted' });
                
                const result = runMarchingCubes(data, width, height, depth, isoValue);
                
                postMessage({
                    type: 'processingComplete',
                    vertices: result.vertices.buffer,
                    normals: result.normals.buffer,
                    triangleCount: result.triangleCount
                }, [result.vertices.buffer, result.normals.buffer]);
                
            } catch (error) {
                console.error('Processing error:', error);
                postMessage({ type: 'error', message: error.message });
            }
            break;
            
        default:
            console.log('Unknown message type:', type);
    }
};

loadWasm().catch(err => console.error('Initial module load failed:', err));
