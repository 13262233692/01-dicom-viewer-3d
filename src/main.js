import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const mprVertexShader = `
    varying vec3 vUvw;
    varying vec3 vWorldPos;
    void main() {
        vUvw = position;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
    }
`;

const mprFragmentShader = `
    uniform sampler3D volumeTexture;
    uniform vec3 volumeSize;
    uniform float windowCenter;
    uniform float windowWidth;
    uniform vec3 sliceNormal;
    uniform float sliceOffset;
    uniform float opacity;
    
    varying vec3 vUvw;
    varying vec3 vWorldPos;
    
    void main() {
        vec3 uvw = vUvw / volumeSize;
        uvw = clamp(uvw, vec3(0.0001), vec3(0.9999));
        
        float normVal = texture(volumeTexture, uvw).r;
        float huValue = normVal * 2000.0 - 1000.0;
        
        float lower = windowCenter - windowWidth / 2.0;
        float upper = windowCenter + windowWidth / 2.0;
        float gray = clamp((huValue - lower) / (upper - lower), 0.0, 1.0);
        
        if (gray <= 0.01) {
            discard;
        }
        
        gl_FragColor = vec4(vec3(gray), opacity);
    }
`;

const mpr2DVertexShader = `
    attribute vec2 corner;
    uniform vec2 canvasSize;
    uniform float sliceIndex;
    uniform int planeAxis;
    uniform vec3 volumeSize;
    varying vec3 vUvw;
    
    void main() {
        vec3 uvw;
        if (planeAxis == 0) {
            uvw = vec3(
                sliceIndex / volumeSize.x,
                corner.x,
                corner.y
            );
        } else if (planeAxis == 1) {
            uvw = vec3(
                corner.x,
                sliceIndex / volumeSize.y,
                corner.y
            );
        } else {
            uvw = vec3(
                corner.x,
                corner.y,
                sliceIndex / volumeSize.z
            );
        }
        vUvw = uvw;
        
        vec2 pos = corner * 2.0 - 1.0;
        float aspectRatio = canvasSize.x / canvasSize.y;
        if (aspectRatio > 1.0) {
            pos.x /= aspectRatio;
        } else {
            pos.y *= aspectRatio;
        }
        gl_Position = vec4(pos, 0.0, 1.0);
    }
`;

const mpr2DFragmentShader = `
    uniform sampler3D volumeTexture;
    uniform vec3 volumeSize;
    uniform float windowCenter;
    uniform float windowWidth;
    uniform int planeAxis;
    
    varying vec3 vUvw;
    
    void main() {
        vec3 uvw = clamp(vUvw, vec3(0.0001), vec3(0.9999));
        float normVal = texture(volumeTexture, uvw).r;
        float huValue = normVal * 2000.0 - 1000.0;
        
        float lower = windowCenter - windowWidth / 2.0;
        float upper = windowCenter + windowWidth / 2.0;
        float gray = clamp((huValue - lower) / (upper - lower), 0.0, 1.0);
        
        gl_FragColor = vec4(vec3(gray), 1.0);
    }
`;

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
        this.volumeTexture = null;
        this.generation = 0;
        this.debounceTimer = null;
        this.debounceDelay = 150;
        this.volumeCachedInWorker = false;
        this.volumeReadyForMPR = false;
        
        this.volumeWidth = 0;
        this.volumeHeight = 0;
        this.volumeDepth = 0;
        
        this.windowCenter = 100;
        this.windowWidth = 400;
        
        this.sliceIndexX = 0;
        this.sliceIndexY = 0;
        this.sliceIndexZ = 0;
        
        this.cuttingPlanes = {};
        this.planeMaterials = {};
        this.mprRenderers = {};
        this.mprScenes = {};
        this.mprCameras = {};
        this.mprMaterials = {};
        
        this.uiInitialized = false;
        
        this.init();
    }
    
    init() {
        this.initThreeJS();
        this.initWorker();
        this.initUI();
        this.uiInitialized = true;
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
            const { type, message, vertices, normals, triangleCount, generation, huData, width, height, depth } = e.data;
            
            switch (type) {
                case 'wasmLoaded':
                    console.log('WASM module loaded successfully');
                    this.updateStatus('Module loaded. Ready to process.');
                    break;
                    
                case 'volumeCached':
                    this.volumeCachedInWorker = true;
                    this.updateStatus('Volume cached. Requesting HU data...');
                    this.worker.postMessage({ type: 'getHUVolume' });
                    break;
                    
                case 'huVolumeReady':
                    this.handleHUVolumeReady(huData, width, height, depth);
                    break;
                    
                case 'processingStarted':
                    this.isProcessing = true;
                    this.updateStatus('Processing volume data...');
                    break;
                    
                case 'processingComplete':
                    if (generation !== this.generation) break;
                    this.isProcessing = false;
                    this.updateStatus(`Complete. ${triangleCount} triangles.`);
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
    
    handleHUVolumeReady(huDataBuffer, w, h, d) {
        this.volumeWidth = w;
        this.volumeHeight = h;
        this.volumeDepth = d;
        
        this.sliceIndexX = Math.floor(w / 2);
        this.sliceIndexY = Math.floor(h / 2);
        this.sliceIndexZ = Math.floor(d / 2);
        
        const huArray = new Float32Array(huDataBuffer);
        
        const redData = new Uint8Array(w * h * d);
        for (let i = 0; i < w * h * d; i++) {
            const hu = huArray[i];
            const norm = (hu + 1000) / 2000;
            const clamped = Math.max(0, Math.min(1, norm));
            redData[i] = Math.floor(clamped * 255);
        }
        
        this.volumeTexture = new THREE.DataTexture3D(
            redData,
            w,
            h,
            d
        );
        this.volumeTexture.format = THREE.RedFormat;
        this.volumeTexture.type = THREE.UnsignedByteType;
        this.volumeTexture.minFilter = THREE.LinearFilter;
        this.volumeTexture.magFilter = THREE.LinearFilter;
        this.volumeTexture.wrapS = THREE.ClampToEdgeWrapping;
        this.volumeTexture.wrapT = THREE.ClampToEdgeWrapping;
        this.volumeTexture.wrapR = THREE.ClampToEdgeWrapping;
        this.volumeTexture.generateMipmaps = false;
        this.volumeTexture.needsUpdate = true;
        
        this.volumeReadyForMPR = true;
        this.updateStatus(`HU volume ready: ${w}x${h}x${d}. Creating MPR views...`);
        
        this.createCuttingPlanes();
        this.setupMPRViewports();
        this.updateAllMPRViews();
        this.initMPRSliders();
    }
    
    createCuttingPlanes() {
        if (!this.volumeReadyForMPR) return;
        
        const w = this.volumeWidth;
        const h = this.volumeHeight;
        const d = this.volumeDepth;
        
        const sagittalGeom = new THREE.PlaneGeometry(h, d);
        const coronalGeom = new THREE.PlaneGeometry(w, d);
        const axialGeom = new THREE.PlaneGeometry(w, h);
        
        const createMPRMaterial = (normal, axisName, color) => {
            return new THREE.ShaderMaterial({
                uniforms: {
                    volumeTexture: { value: this.volumeTexture },
                    volumeSize: { value: new THREE.Vector3(w, h, d) },
                    windowCenter: { value: this.windowCenter },
                    windowWidth: { value: this.windowWidth },
                    sliceNormal: { value: normal.clone() },
                    sliceOffset: { value: 0 },
                    opacity: { value: 0.85 }
                },
                vertexShader: mprVertexShader,
                fragmentShader: mprFragmentShader,
                side: THREE.DoubleSide,
                transparent: true,
                depthWrite: false
            });
        };
        
        this.planeMaterials.sagittal = createMPRMaterial(new THREE.Vector3(1, 0, 0), 'sagittal', 0xff4444);
        this.planeMaterials.coronal = createMPRMaterial(new THREE.Vector3(0, 1, 0), 'coronal', 0x44ff44);
        this.planeMaterials.axial = createMPRMaterial(new THREE.Vector3(0, 0, 1), 'axial', 0x4444ff);
        
        this.cuttingPlanes.sagittal = new THREE.Mesh(sagittalGeom, this.planeMaterials.sagittal);
        this.cuttingPlanes.sagittal.rotation.y = Math.PI / 2;
        this.cuttingPlanes.sagittal.position.set(w / 2, h / 2, d / 2);
        this.scene.add(this.cuttingPlanes.sagittal);
        
        this.cuttingPlanes.coronal = new THREE.Mesh(coronalGeom, this.planeMaterials.coronal);
        this.cuttingPlanes.coronal.rotation.x = -Math.PI / 2;
        this.cuttingPlanes.coronal.position.set(w / 2, h / 2, d / 2);
        this.scene.add(this.cuttingPlanes.coronal);
        
        this.cuttingPlanes.axial = new THREE.Mesh(axialGeom, this.planeMaterials.axial);
        this.cuttingPlanes.axial.position.set(w / 2, h / 2, d / 2);
        this.scene.add(this.cuttingPlanes.axial);
        
        const boxGeometry = new THREE.BoxGeometry(w, h, d);
        const boxMaterial = new THREE.MeshBasicMaterial({
            color: 0x4fc3f7,
            wireframe: true,
            transparent: true,
            opacity: 0.3
        });
        const boundingBox = new THREE.Mesh(boxGeometry, boxMaterial);
        boundingBox.position.set(w / 2, h / 2, d / 2);
        this.scene.add(boundingBox);
        
        this.camera.position.set(w * 1.5, h * 1.2, d * 1.5);
        this.controls.target.set(w / 2, h / 2, d / 2);
        this.controls.update();
    }
    
    setupMPRViewports() {
        const mprContainer = document.getElementById('mpr-sidebar');
        if (!mprContainer) return;
        
        mprContainer.innerHTML = '';
        
        const viewports = [
            { key: 'axial', label: '轴状面 Axial (Z)', axis: 2, color: '#4444ff' },
            { key: 'coronal', label: '冠状面 Coronal (Y)', axis: 1, color: '#44ff44' },
            { key: 'sagittal', label: '矢状面 Sagittal (X)', axis: 0, color: '#ff4444' }
        ];
        
        viewports.forEach(vp => {
            const vpDiv = document.createElement('div');
            vpDiv.style.marginBottom = '15px';
            vpDiv.style.border = `1px solid ${vp.color}`;
            vpDiv.style.borderRadius = '4px';
            vpDiv.style.overflow = 'hidden';
            
            const label = document.createElement('div');
            label.style.background = vp.color;
            label.style.color = 'white';
            label.style.padding = '4px 8px';
            label.style.fontSize = '11px';
            label.style.fontWeight = 'bold';
            label.textContent = vp.label;
            vpDiv.appendChild(label);
            
            const canvas = document.createElement('canvas');
            canvas.width = 240;
            canvas.height = 240;
            canvas.style.display = 'block';
            canvas.style.background = '#000';
            canvas.style.width = '100%';
            canvas.id = `mpr-canvas-${vp.key}`;
            vpDiv.appendChild(canvas);
            
            this.initMPRRenderer(vp.key, vp.axis, canvas);
            
            mprContainer.appendChild(vpDiv);
        });
    }
    
    initMPRRenderer(key, axis, canvas) {
        const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
        renderer.setPixelRatio(window.devicePixelRatio);
        renderer.setSize(canvas.width, canvas.height, false);
        this.mprRenderers[key] = renderer;
        
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x000000);
        this.mprScenes[key] = scene;
        
        const camera = new THREE.Camera();
        this.mprCameras[key] = camera;
        
        const corners = new Float32Array([
            0, 0,
            1, 0,
            1, 1,
            0, 0,
            1, 1,
            0, 1
        ]);
        
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('corner', new THREE.BufferAttribute(corners, 2));
        
        const material = new THREE.ShaderMaterial({
            uniforms: {
                volumeTexture: { value: this.volumeTexture },
                volumeSize: { value: new THREE.Vector3(this.volumeWidth, this.volumeHeight, this.volumeDepth) },
                windowCenter: { value: this.windowCenter },
                windowWidth: { value: this.windowWidth },
                planeAxis: { value: axis },
                sliceIndex: { value: 0 },
                canvasSize: { value: new THREE.Vector2(canvas.width, canvas.height) }
            },
            vertexShader: mpr2DVertexShader,
            fragmentShader: mpr2DFragmentShader
        });
        this.mprMaterials[key] = material;
        
        const mesh = new THREE.Mesh(geom, material);
        scene.add(mesh);
    }
    
    initMPRSliders() {
        const sliderContainer = document.getElementById('mpr-sliders');
        if (!sliderContainer) return;
        
        sliderContainer.innerHTML = '';
        
        const sliderConfigs = [
            { key: 'sagittal', label: '矢状面 X', min: 0, max: this.volumeWidth - 1, val: this.sliceIndexX, prop: 'sliceIndexX', axis: 0 },
            { key: 'coronal', label: '冠状面 Y', min: 0, max: this.volumeHeight - 1, val: this.sliceIndexY, prop: 'sliceIndexY', axis: 1 },
            { key: 'axial', label: '轴状面 Z', min: 0, max: this.volumeDepth - 1, val: this.sliceIndexZ, prop: 'sliceIndexZ', axis: 2 }
        ];
        
        sliderConfigs.forEach(cfg => {
            const row = document.createElement('div');
            row.style.marginBottom = '10px';
            
            const label = document.createElement('div');
            label.style.fontSize = '11px';
            label.style.marginBottom = '3px';
            label.style.display = 'flex';
            label.style.justifyContent = 'space-between';
            const nameSpan = document.createElement('span');
            nameSpan.textContent = cfg.label;
            const valSpan = document.createElement('span');
            valSpan.textContent = cfg.val;
            valSpan.id = `mpr-slider-val-${cfg.key}`;
            valSpan.style.color = '#4fc3f7';
            valSpan.style.fontWeight = 'bold';
            label.appendChild(nameSpan);
            label.appendChild(valSpan);
            row.appendChild(label);
            
            const slider = document.createElement('input');
            slider.type = 'range';
            slider.min = cfg.min;
            slider.max = cfg.max;
            slider.value = cfg.val;
            slider.style.width = '100%';
            slider.oninput = () => {
                const v = parseInt(slider.value);
                this[cfg.prop] = v;
                document.getElementById(`mpr-slider-val-${cfg.key}`).textContent = v;
                this.updateCuttingPlanePosition(cfg.key, cfg.axis, v);
                this.updateMPRView(cfg.key);
            };
            row.appendChild(slider);
            
            sliderContainer.appendChild(row);
        });
    }
    
    updateCuttingPlanePosition(key, axis, index) {
        if (!this.cuttingPlanes[key]) return;
        
        const w = this.volumeWidth;
        const h = this.volumeHeight;
        const d = this.volumeDepth;
        
        const plane = this.cuttingPlanes[key];
        const pos = plane.position.clone();
        
        if (axis === 0) {
            pos.x = index;
        } else if (axis === 1) {
            pos.y = index;
        } else {
            pos.z = index;
        }
        
        plane.position.copy(pos);
    }
    
    updateAllMPRViews() {
        this.updateMPRView('sagittal');
        this.updateMPRView('coronal');
        this.updateMPRView('axial');
        
        this.updateCuttingPlanePosition('sagittal', 0, this.sliceIndexX);
        this.updateCuttingPlanePosition('coronal', 1, this.sliceIndexY);
        this.updateCuttingPlanePosition('axial', 2, this.sliceIndexZ);
        
        this.updateWindowLevelUniforms();
    }
    
    updateMPRView(key) {
        if (!this.mprMaterials[key]) return;
        this.mprMaterials[key].uniforms.sliceIndex.value = this[`sliceIndex${key === 'sagittal' ? 'X' : key === 'coronal' ? 'Y' : 'Z'}`];
        this.mprMaterials[key].uniforms.windowCenter.value = this.windowCenter;
        this.mprMaterials[key].uniforms.windowWidth.value = this.windowWidth;
        this.mprRenderers[key].render(this.mprScenes[key], this.mprCameras[key]);
    }
    
    updateWindowLevelUniforms() {
        Object.keys(this.mprMaterials).forEach(key => {
            this.mprMaterials[key].uniforms.windowCenter.value = this.windowCenter;
            this.mprMaterials[key].uniforms.windowWidth.value = this.windowWidth;
        });
        Object.keys(this.planeMaterials).forEach(key => {
            this.planeMaterials[key].uniforms.windowCenter.value = this.windowCenter;
            this.planeMaterials[key].uniforms.windowWidth.value = this.windowWidth;
        });
    }
    
    initUI() {
        const controlsDiv = document.createElement('div');
        controlsDiv.style.position = 'absolute';
        controlsDiv.style.top = '10px';
        controlsDiv.style.left = '10px';
        controlsDiv.style.background = 'rgba(0, 0, 0, 0.85)';
        controlsDiv.style.padding = '15px';
        controlsDiv.style.borderRadius = '8px';
        controlsDiv.style.color = 'white';
        controlsDiv.style.fontFamily = 'Arial, sans-serif';
        controlsDiv.style.zIndex = '100';
        controlsDiv.style.minWidth = '260px';
        
        const title = document.createElement('h2');
        title.textContent = 'DICOM 3D Viewer + MPR';
        title.style.margin = '0 0 12px 0';
        title.style.fontSize = '16px';
        title.style.color = '#4fc3f7';
        controlsDiv.appendChild(title);
        
        this.statusDiv = document.createElement('div');
        this.statusDiv.style.marginBottom = '12px';
        this.statusDiv.style.fontSize = '11px';
        this.statusDiv.style.color = '#aaa';
        this.statusDiv.textContent = 'Initializing...';
        controlsDiv.appendChild(this.statusDiv);
        
        const loadButton = document.createElement('button');
        loadButton.textContent = 'Load Volume Data';
        loadButton.style.width = '100%';
        loadButton.style.padding = '8px';
        loadButton.style.marginBottom = '10px';
        loadButton.style.background = '#4fc3f7';
        loadButton.style.color = 'white';
        loadButton.style.border = 'none';
        loadButton.style.borderRadius = '4px';
        loadButton.style.cursor = 'pointer';
        loadButton.style.fontSize = '13px';
        loadButton.onclick = () => this.loadVolumeData();
        controlsDiv.appendChild(loadButton);
        
        const wlTitle = document.createElement('div');
        wlTitle.textContent = 'Window/Level (HU)';
        wlTitle.style.fontSize = '11px';
        wlTitle.style.fontWeight = 'bold';
        wlTitle.style.marginTop = '8px';
        wlTitle.style.marginBottom = '4px';
        controlsDiv.appendChild(wlTitle);
        
        const wcRow = document.createElement('div');
        wcRow.style.display = 'flex';
        wcRow.style.alignItems = 'center';
        wcRow.style.marginBottom = '4px';
        const wcLabel = document.createElement('span');
        wcLabel.textContent = 'Center:';
        wcLabel.style.fontSize = '11px';
        wcLabel.style.width = '48px';
        wcRow.appendChild(wcLabel);
        this.wcSlider = document.createElement('input');
        this.wcSlider.type = 'range';
        this.wcSlider.min = '-1000';
        this.wcSlider.max = '1000';
        this.wcSlider.value = this.windowCenter;
        this.wcSlider.style.flex = '1';
        this.wcSlider.oninput = () => {
            this.windowCenter = parseFloat(this.wcSlider.value);
            this.wcValue.textContent = this.windowCenter;
            this.updateAllMPRViews();
        };
        wcRow.appendChild(this.wcSlider);
        this.wcValue = document.createElement('span');
        this.wcValue.textContent = this.windowCenter;
        this.wcValue.style.width = '40px';
        this.wcValue.style.textAlign = 'right';
        this.wcValue.style.color = '#4fc3f7';
        this.wcValue.style.fontSize = '11px';
        this.wcValue.style.fontWeight = 'bold';
        wcRow.appendChild(this.wcValue);
        controlsDiv.appendChild(wcRow);
        
        const wwRow = document.createElement('div');
        wwRow.style.display = 'flex';
        wwRow.style.alignItems = 'center';
        wwRow.style.marginBottom = '8px';
        const wwLabel = document.createElement('span');
        wwLabel.textContent = 'Width:';
        wwLabel.style.fontSize = '11px';
        wwLabel.style.width = '48px';
        wwRow.appendChild(wwLabel);
        this.wwSlider = document.createElement('input');
        this.wwSlider.type = 'range';
        this.wwSlider.min = '10';
        this.wwSlider.max = '2000';
        this.wwSlider.value = this.windowWidth;
        this.wwSlider.style.flex = '1';
        this.wwSlider.oninput = () => {
            this.windowWidth = parseFloat(this.wwSlider.value);
            this.wwValue.textContent = this.windowWidth;
            this.updateAllMPRViews();
        };
        wwRow.appendChild(this.wwSlider);
        this.wwValue = document.createElement('span');
        this.wwValue.textContent = this.windowWidth;
        this.wwValue.style.width = '40px';
        this.wwValue.style.textAlign = 'right';
        this.wwValue.style.color = '#4fc3f7';
        this.wwValue.style.fontSize = '11px';
        this.wwValue.style.fontWeight = 'bold';
        wwRow.appendChild(this.wwValue);
        controlsDiv.appendChild(wwRow);
        
        const presetsDiv = document.createElement('div');
        presetsDiv.style.display = 'grid';
        presetsDiv.style.gridTemplateColumns = '1fr 1fr';
        presetsDiv.style.gap = '4px';
        presetsDiv.style.marginBottom = '10px';
        const presets = [
            { name: 'Bone', wc: 300, ww: 1500 },
            { name: 'Soft', wc: 40, ww: 400 },
            { name: 'Lung', wc: -500, ww: 1500 },
            { name: 'Brain', wc: 35, ww: 100 }
        ];
        presets.forEach(p => {
            const btn = document.createElement('button');
            btn.textContent = p.name;
            btn.style.padding = '4px';
            btn.style.fontSize = '10px';
            btn.style.border = 'none';
            btn.style.borderRadius = '3px';
            btn.style.cursor = 'pointer';
            btn.style.background = '#333';
            btn.style.color = 'white';
            btn.onclick = () => {
                this.windowCenter = p.wc;
                this.windowWidth = p.ww;
                this.wcSlider.value = p.wc;
                this.wcValue.textContent = p.wc;
                this.wwSlider.value = p.ww;
                this.wwValue.textContent = p.ww;
                this.updateAllMPRViews();
            };
            presetsDiv.appendChild(btn);
        });
        controlsDiv.appendChild(presetsDiv);
        
        const isoLabel = document.createElement('label');
        isoLabel.textContent = 'Isosurface Value (Marching Cubes):';
        isoLabel.style.display = 'block';
        isoLabel.style.marginBottom = '4px';
        isoLabel.style.fontSize = '11px';
        controlsDiv.appendChild(isoLabel);
        
        this.isoSlider = document.createElement('input');
        this.isoSlider.type = 'range';
        this.isoSlider.min = '-1000';
        this.isoSlider.max = '1000';
        this.isoSlider.value = '100';
        this.isoSlider.style.width = '100%';
        this.isoSlider.style.marginBottom = '4px';
        this.isoSlider.oninput = () => {
            this.isoValueDisplay.textContent = this.isoSlider.value;
            this.debouncedProcessVolume();
        };
        controlsDiv.appendChild(this.isoSlider);
        
        this.isoValueDisplay = document.createElement('div');
        this.isoValueDisplay.style.textAlign = 'center';
        this.isoValueDisplay.style.fontSize = '12px';
        this.isoValueDisplay.style.fontWeight = 'bold';
        this.isoValueDisplay.style.color = '#66bb6a';
        this.isoValueDisplay.style.marginBottom = '8px';
        this.isoValueDisplay.textContent = '100';
        controlsDiv.appendChild(this.isoValueDisplay);
        
        const processButton = document.createElement('button');
        processButton.textContent = 'Run Marching Cubes';
        processButton.style.width = '100%';
        processButton.style.padding = '8px';
        processButton.style.background = '#66bb6a';
        processButton.style.color = 'white';
        processButton.style.border = 'none';
        processButton.style.borderRadius = '4px';
        processButton.style.cursor = 'pointer';
        processButton.style.fontSize = '13px';
        processButton.onclick = () => this.processVolume();
        controlsDiv.appendChild(processButton);
        
        const infoDiv = document.createElement('div');
        infoDiv.style.marginTop = '12px';
        infoDiv.style.fontSize = '10px';
        infoDiv.style.color = '#666';
        infoDiv.innerHTML = `
            <p style="margin:2px 0"><strong>3D Controls:</strong></p>
            <p style="margin:2px 0">• LClick+drag: Rotate</p>
            <p style="margin:2px 0">• RClick+drag: Pan</p>
            <p style="margin:2px 0">• Scroll: Zoom</p>
        `;
        controlsDiv.appendChild(infoDiv);
        
        this.container.appendChild(controlsDiv);
        
        const sidebar = document.createElement('div');
        sidebar.style.position = 'absolute';
        sidebar.style.top = '10px';
        sidebar.style.right = '10px';
        sidebar.style.background = 'rgba(0, 0, 0, 0.85)';
        sidebar.style.padding = '15px';
        sidebar.style.borderRadius = '8px';
        sidebar.style.color = 'white';
        sidebar.style.fontFamily = 'Arial, sans-serif';
        sidebar.style.zIndex = '100';
        sidebar.style.width = '270px';
        
        const mprTitle = document.createElement('h3');
        mprTitle.textContent = 'MPR 多平面重建';
        mprTitle.style.margin = '0 0 10px 0';
        mprTitle.style.fontSize = '14px';
        mprTitle.style.color = '#ffcc00';
        sidebar.appendChild(mprTitle);
        
        const mprSidebar = document.createElement('div');
        mprSidebar.id = 'mpr-sidebar';
        sidebar.appendChild(mprSidebar);
        
        const slidersTitle = document.createElement('h3');
        slidersTitle.textContent = '切面位置';
        slidersTitle.style.margin = '15px 0 10px 0';
        slidersTitle.style.fontSize = '12px';
        slidersTitle.style.color = '#ffcc00';
        sidebar.appendChild(slidersTitle);
        
        const slidersContainer = document.createElement('div');
        slidersContainer.id = 'mpr-sliders';
        sidebar.appendChild(slidersContainer);
        
        this.container.appendChild(sidebar);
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
            
            this.updateStatus(`Loaded: ${width}x${height}x${depth} voxels. Caching...`);
            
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
            this.updateStatus('Volume data not yet cached. Please wait...');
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
            flatShading: false,
            transparent: true,
            opacity: 0.7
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
        
        if (this.volumeReadyForMPR) {
            Object.keys(this.mprRenderers).forEach(key => {
                this.mprRenderers[key].render(this.mprScenes[key], this.mprCameras[key]);
            });
        }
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
        Object.keys(this.mprRenderers).forEach(key => {
            this.mprRenderers[key].dispose();
        });
        if (this.volumeTexture) {
            this.volumeTexture.dispose();
        }
        this.renderer.dispose();
    }
}

export default DICOMViewer3D;
