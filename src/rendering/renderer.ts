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

interface DrawStats {
  points: number;
  lines: number;
}

export class BasicRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private positionBuffer: WebGLBuffer;
  private pointSizeLoc: WebGLUniformLocation;
  private colorLoc: WebGLUniformLocation;
  private attrLoc: number;

  private pointPositions = new Float32Array(MAX_LANDMARKS * 2);
  private linePositions = new Float32Array(this.computeMaxConnections() * 4);
  private devicePixelRatio = window.devicePixelRatio || 1;

  constructor(private canvas: HTMLCanvasElement, private buffers: TrackerBuffers) {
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
    this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA);
    this.gl.disable(this.gl.DEPTH_TEST);

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  draw(): DrawStats {
    const gl = this.gl;
    const stats: DrawStats = { points: 0, lines: 0 };
    this.resize();

    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 0.3);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const { points, lines } = this.buildGeometry();
    stats.points = points;
    stats.lines = lines;

    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);

    // Draw lines
    if (lines > 0) {
      gl.bufferData(
        gl.ARRAY_BUFFER,
        this.linePositions.subarray(0, lines * 4),
        gl.DYNAMIC_DRAW
      );
      gl.enableVertexAttribArray(this.attrLoc);
      gl.vertexAttribPointer(this.attrLoc, 2, gl.FLOAT, false, 0, 0);
      gl.uniform4f(this.colorLoc, 0.54, 0.82, 1, 0.5);
      gl.uniform1f(this.pointSizeLoc, 1.0);
      gl.drawArrays(gl.LINES, 0, lines * 2);
    }

    // Draw points
    if (points > 0) {
      gl.bufferData(
        gl.ARRAY_BUFFER,
        this.pointPositions.subarray(0, points * 2),
        gl.DYNAMIC_DRAW
      );
      gl.enableVertexAttribArray(this.attrLoc);
      gl.vertexAttribPointer(this.attrLoc, 2, gl.FLOAT, false, 0, 0);
      gl.uniform4f(this.colorLoc, 1, 1, 1, 0.85);
      gl.uniform1f(this.pointSizeLoc, 5.5);
      gl.drawArrays(gl.POINTS, 0, points);
    }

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

  private buildGeometry(): { points: number; lines: number } {
    const { image, counts } = this.buffers;

    let pointCount = 0;
    for (let i = 0; i < MAX_LANDMARKS; i++) {
      if (this.isActiveIndex(i, counts)) {
        const xy = this.readXY(i, image);
        if (!xy) continue;
        const outIndex = pointCount * 2;
        this.pointPositions[outIndex] = xy[0];
        this.pointPositions[outIndex + 1] = xy[1];
        pointCount += 1;
      }
    }

    let lineCount = 0;
    const pushLine = (a: number, b: number) => {
      const pa = this.readXY(a, image);
      const pb = this.readXY(b, image);
      if (!pa || !pb) return;
      const out = lineCount * 4;
      this.linePositions[out] = pa[0];
      this.linePositions[out + 1] = pa[1];
      this.linePositions[out + 2] = pb[0];
      this.linePositions[out + 3] = pb[1];
      lineCount += 1;
    };

    CONNECTION_LAYOUT.pose.forEach(([a, b]) => pushLine(a, b));

    if (counts[1] > 0) {
      CONNECTION_LAYOUT.leftHand.forEach(([a, b]) => pushLine(a, b));
    }
    if (counts[2] > 0) {
      CONNECTION_LAYOUT.rightHand.forEach(([a, b]) => pushLine(a, b));
    }
    if (counts[3] > 0) {
      CONNECTION_LAYOUT.face.forEach(([a, b]) => pushLine(a, b));
    }

    return { points: pointCount, lines: lineCount };
  }

  private readXY(index: number, buffer: Float32Array): [number, number] | null {
    const base = index * COMPONENTS_PER_LANDMARK;
    const x = buffer[base];
    const y = buffer[base + 1];
    if (x < 0 || y < 0 || x > 1 || y > 1) return null;
    // Convert to clip space (-1..1) and flip Y for WebGL.
    return [x * 2 - 1, (1 - y) * 2 - 1];
  }

  private isActiveIndex(index: number, counts: Uint32Array): boolean {
    if (index < LANDMARK_LAYOUT.pose.offset + LANDMARK_LAYOUT.pose.length) {
      return index < LANDMARK_LAYOUT.pose.offset + (counts[0] || 0);
    }
    if (
      index >= LANDMARK_LAYOUT.leftHand.offset &&
      index < LANDMARK_LAYOUT.leftHand.offset + LANDMARK_LAYOUT.leftHand.length
    ) {
      const rel = index - LANDMARK_LAYOUT.leftHand.offset;
      return rel < (counts[1] || 0);
    }
    if (
      index >= LANDMARK_LAYOUT.rightHand.offset &&
      index < LANDMARK_LAYOUT.rightHand.offset + LANDMARK_LAYOUT.rightHand.length
    ) {
      const rel = index - LANDMARK_LAYOUT.rightHand.offset;
      return rel < (counts[2] || 0);
    }
    if (index >= LANDMARK_LAYOUT.face.offset) {
      const rel = index - LANDMARK_LAYOUT.face.offset;
      return rel < (counts[3] || 0);
    }
    return false;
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

  private computeMaxConnections(): number {
    return (
      CONNECTION_LAYOUT.pose.length +
      CONNECTION_LAYOUT.leftHand.length +
      CONNECTION_LAYOUT.rightHand.length +
      CONNECTION_LAYOUT.face.length
    );
  }
}
