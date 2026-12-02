/**
 * Glitch strips + RGB split for transitions in the preview (WebGL2). Same maths as the export (strip overlays
 * + rgbashift): each horizontal strip shifts by glitchShift() with the picture underneath where it doesn't reach;
 * red is sampled `rgb` to the right (so it slides left), blue `rgb` to the left; edges smear.
 */
import { GLITCH_BANDS, glitchShift } from '@shared/transitions';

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
uniform sampler2D img; uniform float rgb; uniform float bands[${GLITCH_BANDS}];
void main(){
  int b = int(min(floor(uv.y * ${GLITCH_BANDS}.0), ${GLITCH_BANDS - 1}.0));
  float x = uv.x - bands[b];
  // where a shifted strip doesn't reach, the picture underneath shows (like the export's strip overlays)
  if (x < 0.0 || x > 1.0) x = uv.x;
  vec4 r = texture(img, vec2(x + rgb, uv.y));
  vec4 g = texture(img, vec2(x, uv.y));
  vec4 bl = texture(img, vec2(x - rgb, uv.y));
  o = vec4(r.r, g.g, bl.b, g.a);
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
    [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
    [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
  ])
    gl.texParameteri(gl.TEXTURE_2D, k, v);
  return true;
}

/** `rgb` and `glitch` amounts 0..1, `tick` = glitch pattern; rgbFrac = channel offset as a fraction of the width. */
export function applyGlitch(src: HTMLCanvasElement, rgbFrac: number, glitch: number, tick: number, out: HTMLCanvasElement): HTMLCanvasElement | null {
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
  g.uniform1i(g.getUniformLocation(prog!, 'img'), 0);
  g.uniform1f(g.getUniformLocation(prog!, 'rgb'), rgbFrac);
  const bands = new Float32Array(GLITCH_BANDS);
  for (let b = 0; b < GLITCH_BANDS; b++) bands[b] = glitchShift(glitch, tick, b);
  g.uniform1fv(g.getUniformLocation(prog!, 'bands'), bands);
  g.clearColor(0, 0, 0, 0);
  g.clear(g.COLOR_BUFFER_BIT);
  g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
  if (out.width !== w || out.height !== h) Object.assign(out, { width: w, height: h });
  const o = out.getContext('2d')!;
  o.clearRect(0, 0, w, h);
  o.drawImage(glCanvas!, 0, 0);
  return out;
}
