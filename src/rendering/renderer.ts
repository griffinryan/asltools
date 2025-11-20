import { CONNECTION_LAYOUT } from '../tracking/connections';
import { COMPONENTS_PER_LANDMARK, LANDMARK_LAYOUT, MAX_LANDMARKS } from '../tracking/landmarks';
import type { TrackerBuffers } from '../tracking/tracker';

const VERTEX_SHADER = `#version 300 es
in vec2 a_position;
uniform float u_pointSize;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
  gl_PointSize = u_pointSize;
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
uniform vec4 u_color;
out vec4 outColor;
void main() {
  outColor = u_color;
}
`;

type GroupKey = 'pose' | 'leftHand' | 'rightHand' | 'face';

interface DrawStats {
  points: number;
  lines: number;
}

const GROUP_COLORS: Record<GroupKey, { glow: [number, number, number, number]; core: [number, number, number, number] }> = {
  pose: { glow: [0.32, 0.95, 1, 0.35], core: [0.32, 0.95, 1, 0.95] },
  leftHand: { glow: [1, 0.31, 0.85, 0.35], core: [1, 0.31, 0.85, 0.95] },
  rightHand: { glow: [1, 0.83, 0.28, 0.35], core: [1, 0.83, 0.28, 0.95] },
  face: { glow: [0.35, 0.97, 0.71, 0.28], core: [0.35, 0.97, 0.71, 0.85] }
};

export class BasicRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private positionBuffer: WebGLBuffer;
  private pointSizeLoc: WebGLUniformLocation;
  private colorLoc: WebGLUniformLocation;
  private attrLoc: number;

  private pointBuffers: Record<GroupKey, Float32Array>;
  private lineBuffers: Record<GroupKey, Float32Array>;
  private devicePixelRatio = window.devicePixelRatio || 1;

  private transform = { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 };

  constructor(
    private canvas: HTMLCanvasElement,
    private video: HTMLVideoElement,
    private buffers: TrackerBuffers
  ) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: true });
    if (!gl) throw new Error('WebGL2 context unavailable');
    this.gl = gl;

    this.program = this.createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    this.attrLoc = this.gl.getAttribLocation(this.program, 'a_position');
    this.pointSizeLoc = this.requireUniform(this.program, 'u_pointSize');
    this.colorLoc = this.requireUniform(this.program, 'u_color');

    const posBuffer = this.gl.createBuffer();
    if (!posBuffer) throw new Error('Failed to create position buffer');
    this.positionBuffer = posBuffer;

    this.gl.enable(this.gl.BLEND);
    this.gl.disable(this.gl.DEPTH_TEST);

    this.pointBuffers = {
      pose: new Float32Array(LANDMARK_LAYOUT.pose.length * 2),
      leftHand: new Float32Array(LANDMARK_LAYOUT.leftHand.length * 2),
      rightHand: new Float32Array(LANDMARK_LAYOUT.rightHand.length * 2),
      face: new Float32Array(LANDMARK_LAYOUT.face.length * 2)
    };

    this.lineBuffers = {
      pose: new Float32Array(CONNECTION_LAYOUT.pose.length * 4),
      leftHand: new Float32Array(CONNECTION_LAYOUT.leftHand.length * 4),
      rightHand: new Float32Array(CONNECTION_LAYOUT.rightHand.length * 4),
      face: new Float32Array(CONNECTION_LAYOUT.face.length * 4)
    };

    window.addEventListener('resize', () => this.resize());
    this.video.addEventListener('loadedmetadata', () => this.updateTransform());
    this.resize();
  }

  draw(): DrawStats {
    const gl = this.gl;
    const stats: DrawStats = { points: 0, lines: 0 };
    this.resize();
    this.updateTransform();

    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 0.15);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const geometry = this.buildGeometry();
    stats.points =
      geometry.points.pose +
      geometry.points.leftHand +
      geometry.points.rightHand +
      geometry.points.face;
    stats.lines =
      geometry.lines.pose +
      geometry.lines.leftHand +
      geometry.lines.rightHand +
      geometry.lines.face;

    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.enableVertexAttribArray(this.attrLoc);
    gl.vertexAttribPointer(this.attrLoc, 2, gl.FLOAT, false, 0, 0);

    // Lines with glow + core passes
    (['pose', 'leftHand', 'rightHand', 'face'] as GroupKey[]).forEach((key) => {
      const count = geometry.lines[key];
      if (count === 0) return;
      const color = GROUP_COLORS[key];
      const data = this.lineBuffers[key].subarray(0, count * 4);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);

      gl.uniform1f(this.pointSizeLoc, 1.0);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.uniform4f(this.colorLoc, ...color.glow);
      gl.drawArrays(gl.LINES, 0, count * 2);

      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform4f(this.colorLoc, ...color.core);
      gl.drawArrays(gl.LINES, 0, count * 2);
    });

    // Points with glow + core
    (['pose', 'leftHand', 'rightHand', 'face'] as GroupKey[]).forEach((key) => {
      const count = geometry.points[key];
      if (count === 0) return;
      const color = GROUP_COLORS[key];
      const data = this.pointBuffers[key].subarray(0, count * 2);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);

      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      gl.uniform1f(this.pointSizeLoc, 10.0);
      gl.uniform4f(this.colorLoc, color.glow[0], color.glow[1], color.glow[2], color.glow[3]);
      gl.drawArrays(gl.POINTS, 0, count);

      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(this.pointSizeLoc, 5.0);
      gl.uniform4f(this.colorLoc, color.core[0], color.core[1], color.core[2], color.core[3]);
      gl.drawArrays(gl.POINTS, 0, count);
    });

    return stats;
  }

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width * this.devicePixelRatio));
    const height = Math.max(1, Math.floor(rect.height * this.devicePixelRatio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  private updateTransform() {
    const vw = this.video.videoWidth || 1280;
    const vh = this.video.videoHeight || 720;
    const cw = this.canvas.clientWidth || 1280;
    const ch = this.canvas.clientHeight || 720;
    const videoAspect = vw / vh;
    const canvasAspect = cw / ch;

    if (canvasAspect > videoAspect) {
      // letterbox left/right
      const scaleX = videoAspect / canvasAspect;
      this.transform = { scaleX, scaleY: 1, offsetX: (1 - scaleX) / 2, offsetY: 0 };
    } else {
      // letterbox top/bottom
      const scaleY = canvasAspect / videoAspect;
      this.transform = { scaleX: 1, scaleY, offsetX: 0, offsetY: (1 - scaleY) / 2 };
    }
  }

  private buildGeometry(): {
    points: Record<GroupKey, number>;
    lines: Record<GroupKey, number>;
  } {
    const { image, counts } = this.buffers;

    const pointCounts: Record<GroupKey, number> = {
      pose: 0,
      leftHand: 0,
      rightHand: 0,
      face: 0
    };
    const lineCounts: Record<GroupKey, number> = {
      pose: 0,
      leftHand: 0,
      rightHand: 0,
      face: 0
    };

    this.writePoints('pose', image, counts[0], LANDMARK_LAYOUT.pose.offset, this.pointBuffers.pose, pointCounts);
    this.writePoints('leftHand', image, counts[1], LANDMARK_LAYOUT.leftHand.offset, this.pointBuffers.leftHand, pointCounts);
    this.writePoints('rightHand', image, counts[2], LANDMARK_LAYOUT.rightHand.offset, this.pointBuffers.rightHand, pointCounts);
    this.writePoints('face', image, counts[3], LANDMARK_LAYOUT.face.offset, this.pointBuffers.face, pointCounts);

    this.writeLines('pose', CONNECTION_LAYOUT.pose, image, lineCounts, this.lineBuffers.pose);
    if (counts[1] > 0) {
      this.writeLines('leftHand', CONNECTION_LAYOUT.leftHand, image, lineCounts, this.lineBuffers.leftHand);
    }
    if (counts[2] > 0) {
      this.writeLines('rightHand', CONNECTION_LAYOUT.rightHand, image, lineCounts, this.lineBuffers.rightHand);
    }
    if (counts[3] > 0) {
      this.writeLines('face', CONNECTION_LAYOUT.face, image, lineCounts, this.lineBuffers.face);
    }

    return { points: pointCounts, lines: lineCounts };
  }

  private writePoints(
    group: GroupKey,
    buffer: Float32Array,
    count: number,
    offset: number,
    target: Float32Array,
    tally: Record<GroupKey, number>
  ) {
    let out = 0;
    for (let i = 0; i < count; i++) {
      const base = (offset + i) * COMPONENTS_PER_LANDMARK;
      const x = buffer[base];
      const y = buffer[base + 1];
      if (!this.isValid(x, y)) continue;
      const clip = this.toClip(x, y);
      target[out++] = clip[0];
      target[out++] = clip[1];
    }
    tally[group] = out / 2;
  }

  private writeLines(
    group: GroupKey,
    connections: Array<[number, number]>,
    buffer: Float32Array,
    tally: Record<GroupKey, number>,
    target: Float32Array
  ) {
    let out = 0;
    for (const [a, b] of connections) {
      const baseA = a * COMPONENTS_PER_LANDMARK;
      const baseB = b * COMPONENTS_PER_LANDMARK;
      const ax = buffer[baseA];
      const ay = buffer[baseA + 1];
      const bx = buffer[baseB];
      const by = buffer[baseB + 1];
      if (!this.isValid(ax, ay) || !this.isValid(bx, by)) continue;
      const ac = this.toClip(ax, ay);
      const bc = this.toClip(bx, by);
      target[out++] = ac[0];
      target[out++] = ac[1];
      target[out++] = bc[0];
      target[out++] = bc[1];
    }
    tally[group] = out / 4;
  }

  private isValid(x: number, y: number): boolean {
    return x >= 0 && x <= 1 && y >= 0 && y <= 1;
  }

  private toClip(x: number, y: number): [number, number] {
    const { scaleX, scaleY, offsetX, offsetY } = this.transform;
    const nx = x * scaleX + offsetX;
    const ny = y * scaleY + offsetY;
    return [nx * 2 - 1, (1 - ny) * 2 - 1];
  }

  private createProgram(vertexSrc: string, fragmentSrc: string): WebGLProgram {
    const gl = this.gl;
    const vs = gl.createShader(gl.VERTEX_SHADER);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    if (!vs || !fs) throw new Error('Failed to allocate shaders');

    gl.shaderSource(vs, vertexSrc);
    gl.shaderSource(fs, fragmentSrc);
    gl.compileShader(vs);
    gl.compileShader(fs);

    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
      throw new Error(`Vertex shader error: ${gl.getShaderInfoLog(vs)}`);
    }
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      throw new Error(`Fragment shader error: ${gl.getShaderInfoLog(fs)}`);
    }

    const program = gl.createProgram();
    if (!program) throw new Error('Failed to allocate program');

    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${gl.getProgramInfoLog(program)}`);
    }
    return program;
  }

  private requireUniform(program: WebGLProgram, name: string): WebGLUniformLocation {
    const loc = this.gl.getUniformLocation(program, name);
    if (!loc) {
      throw new Error(`Missing uniform ${name}`);
    }
    return loc;
  }
}
