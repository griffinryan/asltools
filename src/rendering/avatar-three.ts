import {
  AmbientLight,
  AnimationClip,
  AnimationMixer,
  Box3,
  Color,
  Clock,
  DirectionalLight,
  GridHelper,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer
} from 'three';
import type { Object3D } from 'three';
import type { AnimationAction } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { SkinnedMesh } from 'three';

export type AvatarStatus = 'idle' | 'loading' | 'ready' | 'error';

interface AvatarOptions {
  onStatus?: (state: AvatarStatus) => void;
  maxDevicePixelRatio?: number;
  onUpdate?: (delta: number, elapsed: number) => boolean;
}

export class ThreeAvatarRenderer {
  private renderer: WebGLRenderer;
  private scene: Scene;
  private camera: PerspectiveCamera;
  private controls: OrbitControls;
  private loader: GLTFLoader;
  private clock = new Clock();
  private status: AvatarStatus = 'idle';
  private dprCap: number;
  private needsRender = true;
  private rendering = false;
  private resizeObserver: ResizeObserver | null = null;
  private updateFn?: (delta: number, elapsed: number) => boolean;
  private elapsed = 0;
  private modelRoot: Object3D | null = null;
  private grounded = false;
  private skeletonBones: Object3D[] = [];
  private mixer: AnimationMixer | null = null;
  private clips: AnimationClip[] = [];
  private activeAction: AnimationAction | null = null;

  constructor(private canvas: HTMLCanvasElement, options: AvatarOptions = {}) {
    this.dprCap = options.maxDevicePixelRatio ?? 1.75;
    this.updateFn = options.onUpdate;
    this.scene = new Scene();
    this.scene.background = new Color(0x06070b);

    this.camera = new PerspectiveCamera(50, 1, 0.1, 100);
    this.camera.position.set(0, 1.5, 4);

    this.renderer = new WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.dprCap));
    this.renderer.setSize(this.canvas.clientWidth || 1, this.canvas.clientHeight || 1, false);
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMappingExposure = 1.0;

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.target.set(0, 1.1, 0);
    this.controls.addEventListener('change', () => this.requestRender());

    this.loader = new GLTFLoader();

    this.addLights();
    this.addGround();
    this.attachResize();
    this.setStatus('idle', options.onStatus);
    this.requestRender();
  }

  async load(url: string, onStatus?: (state: AvatarStatus) => void): Promise<void> {
    this.setStatus('loading', onStatus);
    try {
      const glb = await this.loader.loadAsync(url);
      this.scene.clear();
      this.addLights(); // re-add after clear
      this.addGround();
      this.scene.add(glb.scene);
      this.modelRoot = glb.scene;
      this.captureSkeletonBones(glb.scene);
      this.clips = glb.animations ?? [];
      this.clips.forEach((clip, index) => {
        if (!clip.name) clip.name = `clip_${index}`;
      });
      this.mixer = this.clips.length ? new AnimationMixer(glb.scene) : null;
      this.activeAction = null;
      this.groundModel();
      this.frameCamera(glb.scene);
      this.setStatus('ready', onStatus);
      this.requestRender();
    } catch (err) {
      console.error('Avatar load failed', err);
      this.setStatus('error', onStatus);
      throw err;
    }
  }

  destroy(): void {
    this.controls.dispose();
    this.renderer.dispose();
    if (this.resizeObserver) this.resizeObserver.disconnect();
  }

  private renderLoop = () => {
    const delta = this.clock.getDelta();
    this.elapsed += delta;
    const changed = this.controls.update();
    if (this.mixer) this.mixer.update(delta);
    const animated = this.updateFn ? this.updateFn(delta, this.elapsed) : false;
    this.renderer.render(this.scene, this.camera);
    if (this.updateFn || this.needsRender || changed || animated) {
      this.needsRender = false;
      requestAnimationFrame(this.renderLoop);
    } else {
      this.rendering = false;
    }
  };

  private addLights(): void {
    const key = new DirectionalLight(0xffffff, 1.0);
    key.position.set(1.2, 1.8, 1.6);
    const fill = new DirectionalLight(0xaecbff, 0.4);
    fill.position.set(-1.4, 0.6, -1.2);
    const ambient = new AmbientLight(0x445566, 0.5);
    this.scene.add(key, fill, ambient);
  }

  private addGround(): void {
    const grid = new GridHelper(6, 12, 0x23313d, 0x1a252f);
    grid.material.opacity = 0.2;
    (grid.material as any).transparent = true;
    grid.position.y = 0;
    this.scene.add(grid);
  }

  private frameCamera(object: Object3D): void {
    const bounds = new Box3().setFromObject(object);
    const size = new Vector3();
    const center = new Vector3();
    bounds.getSize(size);
    bounds.getCenter(center);

    const maxDim = Math.max(size.x, size.y, size.z);
    const fitOffset = 1.6;
    const distance = (maxDim / (2 * Math.tan((Math.PI * this.camera.fov) / 360))) * fitOffset;

    const direction = new Vector3(0, 0, 1);
    this.camera.position.copy(center.clone().add(direction.multiplyScalar(distance)));
    this.camera.near = Math.max(0.1, distance / 10);
    this.camera.far = distance * 20;
    this.camera.updateProjectionMatrix();

    this.controls.target.copy(center);
    this.controls.update();
  }

  private attachResize(): void {
    const resize = () => {
      const width = this.canvas.clientWidth || 1;
      const height = this.canvas.clientHeight || 1;
      const dpr = Math.min(window.devicePixelRatio || 1, this.dprCap);
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.requestRender();
    };
    this.resizeObserver = new ResizeObserver(resize);
    this.resizeObserver.observe(this.canvas);
    window.addEventListener('resize', resize);
    resize();
  }

  private requestRender(): void {
    this.needsRender = true;
    if (!this.rendering) {
      this.rendering = true;
      requestAnimationFrame(this.renderLoop);
    }
  }

  private setStatus(state: AvatarStatus, cb?: (state: AvatarStatus) => void) {
    this.status = state;
    cb?.(state);
  }

  setUpdate(fn: (delta: number, elapsed: number) => boolean): void {
    this.updateFn = fn;
    this.requestRender();
  }

  getModelRoot(): Object3D | null {
    return this.modelRoot;
  }

  getSkeletonBones(): Object3D[] {
    return this.skeletonBones;
  }

  getClipNames(): string[] {
    return this.clips.map((clip) => clip.name);
  }

  playClip(name?: string): void {
    if (!this.mixer || !this.clips.length) return;
    const clip = name ? this.clips.find((c) => c.name === name) : this.clips[0];
    if (!clip) return;
    if (this.activeAction) {
      this.activeAction.fadeOut(0.2);
    }
    const action = this.mixer.clipAction(clip);
    action.reset();
    action.fadeIn(0.2);
    action.play();
    this.activeAction = action;
    this.requestRender();
  }

  private groundModel(): void {
    if (!this.modelRoot || this.grounded) return;
    const bounds = new Box3().setFromObject(this.modelRoot);
    const min = bounds.min;
    const lift = -min.y + 0.02;
    this.modelRoot.position.y += lift;
    // glTF/VRM humanoid rigs conventionally face -Z ("into" the scene). Our
    // camera sits on the +Z side looking back at the model, so without this
    // correction the avatar's back is toward the viewer on load.
    this.modelRoot.rotation.y = Math.PI;
    this.grounded = true;
  }

  private captureSkeletonBones(root: Object3D): void {
    this.skeletonBones = [];
    root.traverse((node) => {
      const skinned = node as SkinnedMesh;
      if ((skinned as any).isSkinnedMesh && skinned.skeleton) {
        this.skeletonBones.push(...skinned.skeleton.bones);
      }
    });
  }
}
