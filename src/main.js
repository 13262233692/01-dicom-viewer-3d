import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

class DICOMViewer3D {
    constructor(containerId) {
        this.container = document.getElementById(containerId);
        if (!this.container) {
            throw new Error(`Container ${containerId} not found`);
        }
        
        this.worker = null;
        this.scene = null;
        this.camera = null;
        this.renderer = null;
        this.controls = null;
        this.mesh = null;
        this.isProcessing = false;
        this.volumeData = null;
        this.volumeMetadata = null;
        this.generation = 0;
        this.debounceTimer = null;
        this.debounceDelay = 150;
        this.volumeCachedInWorker = false;
        
        this.init();
    }
    
    init() {
        this.initThreeJS();
        this.initWorker();
        this.initUI();
        this.animate();
    }
    
    initThreeJS() {
        const width = this.container.clientWidth;
        const height = this.container.clientHeight;
        
        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x1a1a2e);
        
        this.camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 1000);
        this.camera.position.set(100, 100, 100);
        
        this.renderer = new THREE.WebGLRenderer({ antialias: true });
        this.renderer.setSize(width, height);
        this.renderer.setPixelRatio(window.devicePixelRatio);
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFShadowMap;
        this.container.appendChild(this.renderer.domElement);
        
        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.05;
        this.controls.minDistance = 10;
        this.controls.maxDistance = 500;
        
        const ambientLight = new THREE.AmbientLight(0xffffff, 0.4);
        this.scene.add(ambientLight);
        
        const directionalLight = new THREE.DirectionalLight(0xffffff, 0.8);
        directionalLight.position.set(100, 100, 50);
        directionalLight.castShadow = true;
        directionalLight.shadow.mapSize.width = 2048;
        directionalLight.shadow.mapSize.height = 2048;
        this.scene.add(directionalLight);
        
        const backLight = new THREE.DirectionalLight(0xffffff, 0.3);
        backLight.position.set(-50, -50, -50);
        this.scene.add(backLight);
        
        const gridHelper = new THREE.GridHelper(200, 20, 0x444444, 0x333333);
        this.scene.add(gridHelper);
        
        const axesHelper = new THREE.AxesHelper(50);
        this.scene.add(axesHelper);
        
        window.addEventListener('resize', () => this.onWindowResize());
    }
    
    initWorker() {
        this.worker = new Worker(new URL('./workers/dicomWorker.js', import.meta.url), { type: 'module' });
        
        this.worker.onmessage = (e) => {
            const { type, message, vertices, normals, triangleCount, generation } = e.data;
            
            switch (type) {
                case 'wasmLoaded':
                    console.log('WASM module loaded successfully');
                    this.updateStatus('Module loaded. Ready to process.');
                    break;
                    
                case 'volumeCached':
                    this.volumeCachedInWorker = true;
                    this.updateStatus('Volume data cached in worker.');
                    break;
                    
                case 'processingStarted':
                    this.isProcessing = true;
                    this.updateStatus('Processing volume data...');
                    break;
                    
                case 'processingComplete':
                    if (generation !== this.generation) {
                        break;
                    }
                    this.isProcessing = false;
                    this.updateStatus(`Processing complete. ${triangleCount} triangles.`);
                    this.createMesh(new Float32Array(vertices), new Float32Array(normals));
                    break;
                    
                case 'processingCancelled':
                    this.isProcessing = false;
                    break;
                    
                case 'error':
                    this.isProcessing = false;
                    this.updateStatus(`Error: ${message}`);
                    console.error('Worker error:', message);
                    break;
            }
        };
        
        this.worker.onerror = (error) => {
            console.error('Worker error:', error);
            this.updateStatus(`Worker error: ${error.message}`);
        };
    }
    
    initUI() {
        const controlsDiv = document.createElement('div');
        controlsDiv.style.position = 'absolute';
        controlsDiv.style.top = '10px';
        controlsDiv.style.left = '10px';
        controlsDiv.style.background = 'rgba(0, 0, 0, 0.8)';
        controlsDiv.style.padding = '20px';
        controlsDiv.style.borderRadius = '8px';
        controlsDiv.style.color = 'white';
        controlsDiv.style.fontFamily = 'Arial, sans-serif';
        controlsDiv.style.zIndex = '100';
        controlsDiv.style.minWidth = '280px';
        
        const title = document.createElement('h2');
        title.textContent = 'DICOM 3D Viewer';
        title.style.margin = '0 0 15px 0';
        title.style.fontSize = '18px';
        title.style.color = '#4fc3f7';
        controlsDiv.appendChild(title);
        
        this.statusDiv = document.createElement('div');
        this.statusDiv.style.marginBottom = '15px';
        this.statusDiv.style.fontSize = '12px';
        this.statusDiv.style.color = '#aaa';
        this.statusDiv.textContent = 'Initializing...';
        controlsDiv.appendChild(this.statusDiv);
        
        const loadButton = document.createElement('button');
        loadButton.textContent = 'Load Volume Data';
        loadButton.style.width = '100%';
        loadButton.style.padding = '10px';
        loadButton.style.marginBottom = '10px';
        loadButton.style.background = '#4fc3f7';
        loadButton.style.color = 'white';
        loadButton.style.border = 'none';
        loadButton.style.borderRadius = '4px';
        loadButton.style.cursor = 'pointer';
        loadButton.style.fontSize = '14px';
        loadButton.onclick = () => this.loadVolumeData();
        controlsDiv.appendChild(loadButton);
        
        const isoLabel = document.createElement('label');
        isoLabel.textContent = 'Isosurface Value:';
        isoLabel.style.display = 'block';
        isoLabel.style.marginBottom = '5px';
        isoLabel.style.fontSize = '12px';
        controlsDiv.appendChild(isoLabel);
        
        this.isoSlider = document.createElement('input');
        this.isoSlider.type = 'range';
        this.isoSlider.min = '-1000';
        this.isoSlider.max = '1000';
        this.isoSlider.value = '100';
        this.isoSlider.style.width = '100%';
        this.isoSlider.style.marginBottom = '5px';
        this.isoSlider.oninput = () => {
            this.isoValueDisplay.textContent = this.isoSlider.value;
            this.debouncedProcessVolume();
        };
        controlsDiv.appendChild(this.isoSlider);
        
        this.isoValueDisplay = document.createElement('div');
        this.isoValueDisplay.style.textAlign = 'center';
        this.isoValueDisplay.style.fontSize = '14px';
        this.isoValueDisplay.style.fontWeight = 'bold';
        this.isoValueDisplay.style.color = '#4fc3f7';
        this.isoValueDisplay.style.marginBottom = '15px';
        this.isoValueDisplay.textContent = '100';
        controlsDiv.appendChild(this.isoValueDisplay);
        
        const processButton = document.createElement('button');
        processButton.textContent = 'Run Marching Cubes';
        processButton.style.width = '100%';
        processButton.style.padding = '10px';
        processButton.style.background = '#66bb6a';
        processButton.style.color = 'white';
        processButton.style.border = 'none';
        processButton.style.borderRadius = '4px';
        processButton.style.cursor = 'pointer';
        processButton.style.fontSize = '14px';
        processButton.onclick = () => this.processVolume();
        controlsDiv.appendChild(processButton);
        
        const infoDiv = document.createElement('div');
        infoDiv.style.marginTop = '15px';
        infoDiv.style.fontSize = '11px';
        infoDiv.style.color = '#666';
        infoDiv.innerHTML = `
            <p><strong>Controls:</strong></p>
            <p>• Left click + drag: Rotate</p>
            <p>• Right click + drag: Pan</p>
            <p>• Scroll: Zoom</p>
        `;
        controlsDiv.appendChild(infoDiv);
        
        this.container.appendChild(controlsDiv);
    }
    
    debouncedProcessVolume() {
        if (this.debounceTimer !== null) {
            clearTimeout(this.debounceTimer);
        }
        this.debounceTimer = setTimeout(() => {
            this.processVolume();
            this.debounceTimer = null;
        }, this.debounceDelay);
    }
    
    async loadVolumeData() {
        this.updateStatus('Loading volume data from server...');
        
        try {
            const metadataResponse = await fetch('/api/metadata');
            this.volumeMetadata = await metadataResponse.json();
            
            this.updateStatus(`Loading ${this.volumeMetadata.sliceCount} slices...`);
            
            const volumeResponse = await fetch('/api/volume');
            this.volumeData = new Uint8Array(await volumeResponse.arrayBuffer());
            
            const width = parseInt(volumeResponse.headers.get('X-Volume-Width'));
            const height = parseInt(volumeResponse.headers.get('X-Volume-Height'));
            const depth = parseInt(volumeResponse.headers.get('X-Volume-Slices'));
            
            this.volumeMetadata.width = width;
            this.volumeMetadata.height = height;
            this.volumeMetadata.depth = depth;
            
            this.worker.postMessage({
                type: 'cacheVolume',
                data: this.volumeData.buffer.slice(0),
                width,
                height,
                depth
            }, [this.volumeData.buffer.slice(0)]);
            
            this.updateStatus(`Loaded volume: ${width}x${height}x${depth} voxels`);
            
            const boxGeometry = new THREE.BoxGeometry(width, height, depth);
            const boxMaterial = new THREE.MeshBasicMaterial({
                color: 0x4fc3f7,
                wireframe: true,
                transparent: true,
                opacity: 0.3
            });
            const boundingBox = new THREE.Mesh(boxGeometry, boxMaterial);
            boundingBox.position.set(width / 2, height / 2, depth / 2);
            this.scene.add(boundingBox);
            
            this.camera.position.set(width * 1.5, height * 1.2, depth * 1.5);
            this.controls.target.set(width / 2, height / 2, depth / 2);
            this.controls.update();
            
        } catch (error) {
            console.error('Error loading volume data:', error);
            this.updateStatus(`Error loading data: ${error.message}`);
        }
    }
    
    processVolume() {
        if (!this.volumeData) {
            this.updateStatus('No volume data loaded. Please load data first.');
            return;
        }
        
        if (!this.volumeCachedInWorker) {
            this.updateStatus('Volume data not yet cached in worker. Please wait...');
            return;
        }
        
        this.generation++;
        
        const isoValue = parseFloat(this.isoSlider.value);
        
        this.worker.postMessage({
            type: 'processVolume',
            isoValue: isoValue,
            generation: this.generation
        });
    }
    
    createMesh(vertices, normals) {
        if (this.mesh) {
            this.scene.remove(this.mesh);
            this.mesh.geometry.dispose();
            this.mesh.material.dispose();
            this.mesh = null;
        }
        
        if (vertices.length === 0 || normals.length === 0) {
            this.updateStatus('No surface found at current threshold.');
            return;
        }
        
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
        
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        
        const material = new THREE.MeshPhongMaterial({
            color: 0xffffff,
            specular: 0x111111,
            shininess: 30,
            side: THREE.DoubleSide,
            flatShading: false
        });
        
        this.mesh = new THREE.Mesh(geometry, material);
        this.mesh.castShadow = true;
        this.mesh.receiveShadow = true;
        
        this.scene.add(this.mesh);
        
        const box = geometry.boundingBox;
        const center = box.getCenter(new THREE.Vector3());
        this.mesh.position.copy(center);
        
        this.mesh.position.sub(center);
        this.mesh.position.add(new THREE.Vector3(
            this.volumeMetadata.width / 2,
            this.volumeMetadata.height / 2,
            this.volumeMetadata.depth / 2
        ));
        
        console.log('Mesh created with', vertices.length / 3, 'vertices');
    }
    
    updateStatus(message) {
        if (this.statusDiv) {
            this.statusDiv.textContent = message;
        }
    }
    
    onWindowResize() {
        const width = this.container.clientWidth;
        const height = this.container.clientHeight;
        
        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(width, height);
    }
    
    animate() {
        requestAnimationFrame(() => this.animate());
        this.controls.update();
        this.renderer.render(this.scene, this.camera);
    }
    
    dispose() {
        if (this.mesh) {
            this.scene.remove(this.mesh);
            this.mesh.geometry.dispose();
            this.mesh.material.dispose();
            this.mesh = null;
        }
        if (this.worker) {
            this.worker.terminate();
            this.worker = null;
        }
        if (this.debounceTimer !== null) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
        }
        this.renderer.dispose();
    }
}

export default DICOMViewer3D;
