/**
 * Green / blue screen removal in the preview (WebGL2), with the export's maths:
 * alpha = clamp((distance to the key colour − similarity) / smoothness) like ffmpeg colorkey, then spill
 * (the screen colour reflected on the subject) pulled down like ffmpeg despill.
 */
import type { ChromaKey } from '@shared/edl';
import { spillType } from '@shared/edl';

let gl: WebGL2RenderingContext | null = null;
let glCanvas: HTMLCanvasElement | null = null;
let prog: WebGLProgram | null = null;
let tex: WebGLTexture | null = null;
let failed = false;

const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main(){ uv = vec2((p.x+1.0)*0.5, (1.0-p.y)*0.5); gl_Position = vec4(p,0.0,1.0); }`;
const FS = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
uniform sampler2D img; uniform vec3 key; uniform float sim; uniform float smoothness; uniform float spill; uniform int spillType;
void main(){
  vec4 c = texture(img, uv);
  vec3 d = c.rgb - key;
  float diff = sqrt(dot(d, d) / 3.0);
  float a = smoothness > 0.0001 ? clamp((diff - sim) / smoothness, 0.0, 1.0) : (diff > sim ? 1.0 : 0.0);
  vec3 col = c.rgb;
  if (spillType == 1) col.g -= spill * max(col.g - (col.r * 0.5 + col.b * 0.5), 0.0);
  else if (spillType == 2) col.b -= spill * max(col.b - (col.r * 0.5 + col.g * 0.5), 0.0);
  o = vec4(max(col, 0.0), a * c.a);
}`;

function init(): boolean {
  if (gl || failed) return !!gl;
  glCanvas = document.createElement('canvas');
  gl = glCanvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl) {
    failed = true;
    return false;
  }
  const sh = (type: number, src: string) => {
    const s = gl!.createShader(type)!;
    gl!.shaderSource(s, src);
    gl!.compileShader(s);
    return s;
  };
  prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    failed = true;
    gl = null;
    return false;
  }
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const [k, v] of [
    [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
    [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
  ])
    gl.texParameteri(gl.TEXTURE_2D, k, v);
  return true;
}

export function applyKey(src: HTMLCanvasElement, key: ChromaKey, out: HTMLCanvasElement): HTMLCanvasElement | null {
  const w = src.width;
  const h = src.height;
  if (!init() || !w || !h) return null;
  const g = gl!;
  if (glCanvas!.width !== w || glCanvas!.height !== h) Object.assign(glCanvas!, { width: w, height: h });
  g.viewport(0, 0, w, h);
  g.useProgram(prog);
  g.activeTexture(g.TEXTURE0);
  g.bindTexture(g.TEXTURE_2D, tex);
  g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, false);
  g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, src);
  const [r, gg, b] = [1, 3, 5].map((o) => parseInt(key.color.slice(o, o + 2), 16) / 255);
  const u = (n: string) => g.getUniformLocation(prog!, n);
  g.uniform1i(u('img'), 0);
  g.uniform3f(u('key'), r, gg, b);
  g.uniform1f(u('sim'), key.similarity);
  g.uniform1f(u('smoothness'), key.smooth);
  g.uniform1f(u('spill'), key.spill);
  const st = spillType(key.color);
  g.uniform1i(u('spillType'), st === 'green' ? 1 : st === 'blue' ? 2 : 0);
  g.clearColor(0, 0, 0, 0);
  g.clear(g.COLOR_BUFFER_BIT);
  g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
  if (out.width !== w || out.height !== h) Object.assign(out, { width: w, height: h });
  const o = out.getContext('2d')!;
  o.clearRect(0, 0, w, h);
  o.drawImage(glCanvas!, 0, 0);
  return out;
}
