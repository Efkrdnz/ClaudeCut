/**
 * Apply a 3D colour LUT to an image in the preview (WebGL2 3D texture, trilinear: the same lookup the export's
 * ffmpeg lut3d does). One shared GL canvas; the result is copied into a reusable 2D canvas.
 */
let gl: WebGL2RenderingContext | null = null;
let glCanvas: HTMLCanvasElement | null = null;
let prog: WebGLProgram | null = null;
let frameTex: WebGLTexture | null = null;
const luts = new Map<string, WebGLTexture>();
let failed = false;

const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main(){ uv = vec2((p.x+1.0)*0.5, (1.0-p.y)*0.5); gl_Position = vec4(p,0.0,1.0); }`;
const FS = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 uv; out vec4 o;
uniform sampler2D img; uniform sampler3D lut; uniform float n;
void main(){
  vec4 c = texture(img, uv);
  // grid-aligned lookup: 0 → centre of the first texel, 1 → centre of the last
  vec3 t = clamp(c.rgb, 0.0, 1.0) * ((n - 1.0) / n) + 0.5 / n;
  o = vec4(texture(lut, t).rgb, c.a);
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
  frameTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, frameTex);
  for (const [k, v] of [
    [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
    [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
  ])
    gl.texParameteri(gl.TEXTURE_2D, k, v);
  return true;
}

function lutTexture(key: string, data: Float32Array, n: number): WebGLTexture {
  let t = luts.get(key);
  if (t) return t;
  const g = gl!;
  t = g.createTexture()!;
  g.bindTexture(g.TEXTURE_3D, t);
  const bytes = new Uint8Array(n * n * n * 4);
  for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
    bytes[j] = Math.round(Math.max(0, Math.min(1, data[i])) * 255);
    bytes[j + 1] = Math.round(Math.max(0, Math.min(1, data[i + 1])) * 255);
    bytes[j + 2] = Math.round(Math.max(0, Math.min(1, data[i + 2])) * 255);
    bytes[j + 3] = 255;
  }
  g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
  g.texImage3D(g.TEXTURE_3D, 0, g.RGBA8, n, n, n, 0, g.RGBA, g.UNSIGNED_BYTE, bytes);
  for (const [k, v] of [
    [g.TEXTURE_MIN_FILTER, g.LINEAR],
    [g.TEXTURE_MAG_FILTER, g.LINEAR],
    [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE],
    [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE],
    [g.TEXTURE_WRAP_R, g.CLAMP_TO_EDGE],
  ])
    g.texParameteri(g.TEXTURE_3D, k, v);
  if (luts.size > 24) {
    const [old] = luts.keys();
    g.deleteTexture(luts.get(old)!);
    luts.delete(old);
  }
  luts.set(key, t);
  return t;
}

/**
 * Run `src` (w×h) through the LUT; returns a canvas with the result (or null if WebGL isn't available).
 * `key` identifies the LUT contents (texture cache).
 */
export function applyLut3d(src: CanvasImageSource, w: number, h: number, key: string, data: Float32Array, n: number, out: HTMLCanvasElement): HTMLCanvasElement | null {
  if (!init() || !w || !h) return null;
  const g = gl!;
  if (glCanvas!.width !== w || glCanvas!.height !== h) Object.assign(glCanvas!, { width: w, height: h });
  g.viewport(0, 0, w, h);
  g.useProgram(prog);
  g.activeTexture(g.TEXTURE0);
  g.bindTexture(g.TEXTURE_2D, frameTex);
  g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, false);
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, src as TexImageSource);
  g.uniform1i(g.getUniformLocation(prog!, 'img'), 0);
  g.activeTexture(g.TEXTURE1);
  g.bindTexture(g.TEXTURE_3D, lutTexture(key, data, n));
  g.uniform1i(g.getUniformLocation(prog!, 'lut'), 1);
  g.uniform1f(g.getUniformLocation(prog!, 'n'), n);
  g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
  if (out.width !== w || out.height !== h) Object.assign(out, { width: w, height: h });
  const o = out.getContext('2d')!;
  o.clearRect(0, 0, w, h);
  o.drawImage(glCanvas!, 0, 0);
  return out;
}
