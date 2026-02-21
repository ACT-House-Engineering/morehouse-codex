const canvas = document.getElementById("scene");
const statusEl = document.getElementById("renderer-status");

const state = {
  mass: 1.2,
  spin: 0.7,
  disk: 1.1,
  exposure: 1.5,
  camDist: 7.0,
  yaw: 0,
  pitch: 0,
  quality: matchMedia("(pointer: coarse)").matches ? 0.55 : 0.9,
};

const controls = ["mass", "spin", "disk", "exposure"];
for (const id of controls) {
  const input = document.getElementById(id);
  input.addEventListener("input", () => {
    state[id] = Number(input.value);
  });
}

document.getElementById("reset-view").addEventListener("click", () => {
  state.yaw = 0;
  state.pitch = 0;
  state.camDist = 7;
});

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

let renderer;
let dpr = 1;

function resizeCanvas() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.floor(window.innerWidth * dpr));
  const height = Math.max(1, Math.floor(window.innerHeight * dpr));
  if (canvas.width === width && canvas.height === height) {
    return;
  }
  canvas.width = width;
  canvas.height = height;
  renderer?.resize(width, height, dpr);
}

window.addEventListener("resize", resizeCanvas);

const activePointers = new Map();
let lastPinchDistance = null;

canvas.addEventListener("pointerdown", (event) => {
  canvas.setPointerCapture(event.pointerId);
  activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (activePointers.size < 2) {
    lastPinchDistance = null;
  }
});

canvas.addEventListener("pointermove", (event) => {
  const previous = activePointers.get(event.pointerId);
  if (!previous) {
    return;
  }
  const current = { x: event.clientX, y: event.clientY };
  activePointers.set(event.pointerId, current);

  if (activePointers.size === 1) {
    const dx = current.x - previous.x;
    const dy = current.y - previous.y;
    state.yaw += dx * 0.005;
    state.pitch = clamp(state.pitch + dy * 0.005, -1.2, 1.2);
  } else if (activePointers.size === 2) {
    const points = [...activePointers.values()];
    const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
    if (lastPinchDistance !== null) {
      state.camDist = clamp(state.camDist * (lastPinchDistance / Math.max(distance, 1)), 3.2, 16);
    }
    lastPinchDistance = distance;
  }

  event.preventDefault();
});

function releasePointer(event) {
  activePointers.delete(event.pointerId);
  if (activePointers.size < 2) {
    lastPinchDistance = null;
  }
}

canvas.addEventListener("pointerup", releasePointer);
canvas.addEventListener("pointercancel", releasePointer);
canvas.addEventListener("pointerout", releasePointer);

canvas.addEventListener(
  "wheel",
  (event) => {
    state.camDist = clamp(state.camDist + event.deltaY * 0.01, 3.2, 16);
    event.preventDefault();
  },
  { passive: false },
);

async function createRenderer() {
  if (navigator.gpu) {
    try {
      return await createWebGPURenderer(canvas);
    } catch (error) {
      console.warn("WebGPU unavailable, falling back to WebGL2:", error);
    }
  }

  try {
    return createWebGL2Renderer(canvas);
  } catch (error) {
    console.warn("WebGL2 unavailable, falling back to Canvas2D:", error);
  }

  return createCanvas2DRenderer(canvas);
}

function animate(timestampMs) {
  renderer.render(timestampMs * 0.001, state);
  requestAnimationFrame(animate);
}

(async function start() {
  renderer = await createRenderer();
  statusEl.textContent = `Renderer: ${renderer.name}`;
  resizeCanvas();
  requestAnimationFrame(animate);
})();

async function createWebGPURenderer(targetCanvas) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) {
    throw new Error("No WebGPU adapter found.");
  }

  const device = await adapter.requestDevice();
  const context = targetCanvas.getContext("webgpu");
  const format = navigator.gpu.getPreferredCanvasFormat();

  const shaderModule = device.createShaderModule({
    code: `
struct Uniforms {
  viewport: vec4<f32>,
  paramsA: vec4<f32>,
  paramsB: vec4<f32>,
  padding: vec4<f32>,
}

@group(0) @binding(0) var<uniform> u: Uniforms;

fn rotateY(v: vec3<f32>, angle: f32) -> vec3<f32> {
  let c = cos(angle);
  let s = sin(angle);
  return vec3<f32>(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

fn rotateX(v: vec3<f32>, angle: f32) -> vec3<f32> {
  let c = cos(angle);
  let s = sin(angle);
  return vec3<f32>(v.x, v.y * c - v.z * s, v.y * s + v.z * c);
}

fn hash31(p: vec3<f32>) -> f32 {
  return fract(sin(dot(p, vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453123);
}

fn starfield(dir: vec3<f32>) -> vec3<f32> {
  let d = normalize(dir);
  let cell = floor(d * 220.0);
  let h = hash31(cell);
  let sparkle = select(0.0, pow(hash31(cell + vec3<f32>(7.3, 11.1, 3.7)), 22.0) * 9.0, h > 0.9965);
  let haze = pow(max(d.y * 0.5 + 0.5, 0.0), 2.0);
  return vec3<f32>(0.03, 0.05, 0.09) * haze + vec3<f32>(sparkle);
}

@vertex
fn vsMain(@builtin(vertex_index) vertexIndex: u32) -> @builtin(position) vec4<f32> {
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  return vec4<f32>(pos[vertexIndex], 0.0, 1.0);
}

@fragment
fn fsMain(@builtin(position) pixel: vec4<f32>) -> @location(0) vec4<f32> {
  let res = max(u.viewport.xy, vec2<f32>(1.0, 1.0));
  var uv = (pixel.xy / res) * 2.0 - vec2<f32>(1.0, 1.0);
  uv.x *= res.x / res.y;

  let mass = u.viewport.w;
  let spin = u.paramsA.x;
  let diskPower = u.paramsA.y;
  let exposure = u.paramsA.z;
  let cameraDistance = u.paramsA.w;
  let yaw = u.paramsB.x;
  let pitch = u.paramsB.y;
  let quality = clamp(u.paramsB.z, 0.0, 1.0);
  let rs = max(0.18, mass);
  let stepLength = mix(0.16, 0.08, quality);

  var rayDir = normalize(vec3<f32>(uv, -1.8));
  rayDir = rotateX(rayDir, pitch);
  rayDir = rotateY(rayDir, yaw);
  var rayPos = rotateY(rotateX(vec3<f32>(0.0, 0.0, cameraDistance), pitch), yaw);

  var diskAccum = vec3<f32>(0.0);
  var hitHorizon = false;
  var prevY = rayPos.y;

  for (var i: i32 = 0; i < 192; i = i + 1) {
    let r = length(rayPos);
    if (r < rs) {
      hitHorizon = true;
      break;
    }
    if (r > 55.0) {
      break;
    }

    let inv = 1.0 / (r * r + 0.2);
    let gravity = -normalize(rayPos) * (mass * 0.13 * inv);
    let frameDrag = cross(vec3<f32>(0.0, 1.0, 0.0), rayPos) * (spin * 0.002 * inv);
    rayDir = normalize(rayDir + gravity + frameDrag);

    let nextPos = rayPos + rayDir * stepLength;
    if (prevY * nextPos.y <= 0.0) {
      let radial = length(vec2<f32>(nextPos.x, nextPos.z));
      let inner = rs * 1.6;
      let outer = rs * 5.2;
      if (radial > inner && radial < outer) {
        let ring = exp(-pow((radial - rs * 2.6) / (rs * 0.9), 2.0));
        let tangent = normalize(vec3<f32>(-nextPos.z, 0.0, nextPos.x));
        let doppler = clamp(1.0 + dot(tangent, rayDir) * 1.25, 0.25, 2.5);
        let t = clamp((radial - inner) / max(outer - inner, 0.001), 0.0, 1.0);
        let heat = mix(vec3<f32>(1.0, 0.58, 0.18), vec3<f32>(0.95, 0.82, 0.55), t);
        let pulse = 0.75 + 0.25 * sin(u.viewport.z * 1.8 + radial * 2.1);
        diskAccum += heat * ring * doppler * diskPower * pulse * 0.038;
      }
    }

    rayPos = nextPos;
    prevY = rayPos.y;
  }

  let space = starfield(rayDir);
  var color = space * (0.55 + mass * 0.09) + diskAccum;
  color += vec3<f32>(1.0, 0.45, 0.12) * clamp(length(diskAccum) * 0.35, 0.0, 1.4) * 0.35;
  color = vec3<f32>(1.0) - exp(-color * exposure);

  if (hitHorizon) {
    color = vec3<f32>(0.0);
  }

  color = pow(max(color, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(color, 1.0);
}
`,
  });

  const pipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: {
      module: shaderModule,
      entryPoint: "vsMain",
    },
    fragment: {
      module: shaderModule,
      entryPoint: "fsMain",
      targets: [{ format }],
    },
    primitive: {
      topology: "triangle-list",
    },
  });

  const uniformBuffer = device.createBuffer({
    size: 64,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
  });

  function configureContext() {
    context.configure({
      device,
      format,
      alphaMode: "opaque",
    });
  }

  configureContext();

  return {
    name: "WebGPU (Ray Traced)",
    resize() {
      configureContext();
    },
    render(time, renderState) {
      const uniformData = new Float32Array(16);
      uniformData[0] = targetCanvas.width;
      uniformData[1] = targetCanvas.height;
      uniformData[2] = time;
      uniformData[3] = renderState.mass;
      uniformData[4] = renderState.spin;
      uniformData[5] = renderState.disk;
      uniformData[6] = renderState.exposure;
      uniformData[7] = renderState.camDist;
      uniformData[8] = renderState.yaw;
      uniformData[9] = renderState.pitch;
      uniformData[10] = renderState.quality;
      device.queue.writeBuffer(uniformBuffer, 0, uniformData.buffer);

      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });

      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
    },
  };
}

function createWebGL2Renderer(targetCanvas) {
  const gl = targetCanvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "high-performance",
  });

  if (!gl) {
    throw new Error("WebGL2 context not available.");
  }

  const vertexSource = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
void main() {
  gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
}
`;

  const fragmentSource = `#version 300 es
precision highp float;
uniform vec4 uViewport;
uniform vec4 uParamsA;
uniform vec4 uParamsB;
out vec4 fragColor;

vec3 rotateY(vec3 v, float angle) {
  float c = cos(angle);
  float s = sin(angle);
  return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

vec3 rotateX(vec3 v, float angle) {
  float c = cos(angle);
  float s = sin(angle);
  return vec3(v.x, v.y * c - v.z * s, v.y * s + v.z * c);
}

float hash31(vec3 p) {
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453123);
}

vec3 starfield(vec3 dir) {
  vec3 d = normalize(dir);
  vec3 cell = floor(d * 220.0);
  float h = hash31(cell);
  float sparkle = h > 0.9965 ? pow(hash31(cell + vec3(7.3, 11.1, 3.7)), 22.0) * 9.0 : 0.0;
  float haze = pow(max(d.y * 0.5 + 0.5, 0.0), 2.0);
  return vec3(0.03, 0.05, 0.09) * haze + vec3(sparkle);
}

void main() {
  vec2 res = max(uViewport.xy, vec2(1.0));
  vec2 uv = (gl_FragCoord.xy / res) * 2.0 - 1.0;
  uv.x *= res.x / res.y;

  float mass = uViewport.w;
  float spin = uParamsA.x;
  float diskPower = uParamsA.y;
  float exposure = uParamsA.z;
  float cameraDistance = uParamsA.w;
  float yaw = uParamsB.x;
  float pitch = uParamsB.y;
  float quality = clamp(uParamsB.z, 0.0, 1.0);
  float rs = max(0.18, mass);
  float stepLength = mix(0.16, 0.08, quality);

  vec3 rayDir = normalize(vec3(uv, -1.8));
  rayDir = rotateX(rayDir, pitch);
  rayDir = rotateY(rayDir, yaw);
  vec3 rayPos = rotateY(rotateX(vec3(0.0, 0.0, cameraDistance), pitch), yaw);

  vec3 diskAccum = vec3(0.0);
  bool hitHorizon = false;
  float prevY = rayPos.y;

  for (int i = 0; i < 192; i++) {
    float r = length(rayPos);
    if (r < rs) {
      hitHorizon = true;
      break;
    }
    if (r > 55.0) {
      break;
    }

    float inv = 1.0 / (r * r + 0.2);
    vec3 gravity = -normalize(rayPos) * (mass * 0.13 * inv);
    vec3 frameDrag = cross(vec3(0.0, 1.0, 0.0), rayPos) * (spin * 0.002 * inv);
    rayDir = normalize(rayDir + gravity + frameDrag);

    vec3 nextPos = rayPos + rayDir * stepLength;
    if (prevY * nextPos.y <= 0.0) {
      float radial = length(nextPos.xz);
      float inner = rs * 1.6;
      float outer = rs * 5.2;
      if (radial > inner && radial < outer) {
        float ring = exp(-pow((radial - rs * 2.6) / (rs * 0.9), 2.0));
        vec3 tangent = normalize(vec3(-nextPos.z, 0.0, nextPos.x));
        float doppler = clamp(1.0 + dot(tangent, rayDir) * 1.25, 0.25, 2.5);
        float t = clamp((radial - inner) / max(outer - inner, 0.001), 0.0, 1.0);
        vec3 heat = mix(vec3(1.0, 0.58, 0.18), vec3(0.95, 0.82, 0.55), t);
        float pulse = 0.75 + 0.25 * sin(uViewport.z * 1.8 + radial * 2.1);
        diskAccum += heat * ring * doppler * diskPower * pulse * 0.038;
      }
    }

    rayPos = nextPos;
    prevY = rayPos.y;
  }

  vec3 space = starfield(rayDir);
  vec3 color = space * (0.55 + mass * 0.09) + diskAccum;
  color += vec3(1.0, 0.45, 0.12) * clamp(length(diskAccum) * 0.35, 0.0, 1.4) * 0.35;
  color = vec3(1.0) - exp(-color * exposure);
  if (hitHorizon) {
    color = vec3(0.0);
  }

  color = pow(max(color, vec3(0.0)), vec3(1.0 / 2.2));
  fragColor = vec4(color, 1.0);
}
`;

  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = linkProgram(gl, vertexShader, fragmentShader);

  const uViewport = gl.getUniformLocation(program, "uViewport");
  const uParamsA = gl.getUniformLocation(program, "uParamsA");
  const uParamsB = gl.getUniformLocation(program, "uParamsB");
  const vao = gl.createVertexArray();

  return {
    name: "WebGL2 (Shader Fallback)",
    resize(width, height) {
      gl.viewport(0, 0, width, height);
    },
    render(time, renderState) {
      gl.bindVertexArray(vao);
      gl.useProgram(program);
      gl.uniform4f(uViewport, targetCanvas.width, targetCanvas.height, time, renderState.mass);
      gl.uniform4f(uParamsA, renderState.spin, renderState.disk, renderState.exposure, renderState.camDist);
      gl.uniform4f(uParamsB, renderState.yaw, renderState.pitch, renderState.quality, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const error = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(error || "Unknown shader compile error.");
  }
  return shader;
}

function linkProgram(gl, vertexShader, fragmentShader) {
  const program = gl.createProgram();
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const error = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(error || "Unknown program link error.");
  }
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);
  return program;
}

function createCanvas2DRenderer(targetCanvas) {
  const ctx = targetCanvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas2D context not available.");
  }

  let stars = [];

  function regenerateStars(width, height, pixelRatio) {
    const area = width * height;
    const count = clamp(Math.floor(area / (9000 * Math.max(pixelRatio, 1))), 180, 520);
    stars = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      size: Math.random() * 1.8 + 0.3,
      alpha: Math.random() * 0.8 + 0.2,
      phase: Math.random() * Math.PI * 2,
    }));
  }

  return {
    name: "Canvas2D (Basic Fallback)",
    resize(width, height, pixelRatio) {
      regenerateStars(width, height, pixelRatio);
    },
    render(time, renderState) {
      const width = targetCanvas.width;
      const height = targetCanvas.height;

      ctx.clearRect(0, 0, width, height);
      const sky = ctx.createLinearGradient(0, 0, 0, height);
      sky.addColorStop(0, "#0d1321");
      sky.addColorStop(1, "#04070f");
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, width, height);

      for (const star of stars) {
        const pulse = 0.35 + 0.65 * Math.sin(time * 0.6 + star.phase);
        ctx.fillStyle = `rgba(214,229,255,${star.alpha * pulse})`;
        ctx.fillRect(star.x, star.y, star.size, star.size);
      }

      const centerX = width * 0.5 + renderState.yaw * 68 * dpr;
      const centerY = height * 0.5 + renderState.pitch * 64 * dpr;
      const radius = Math.min(width, height) * 0.1 * renderState.mass;

      ctx.save();
      ctx.translate(centerX, centerY);
      ctx.globalCompositeOperation = "screen";

      const halo = ctx.createRadialGradient(0, 0, radius * 0.2, 0, 0, radius * 4.8);
      halo.addColorStop(0, "rgba(255,164,87,0.10)");
      halo.addColorStop(0.35, "rgba(255,129,44,0.24)");
      halo.addColorStop(1, "rgba(8,16,28,0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 4.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.rotate(time * renderState.spin * 0.35);
      ctx.scale(1, 0.3);
      const disk = ctx.createRadialGradient(0, 0, radius * 1.3, 0, 0, radius * 5.5);
      disk.addColorStop(0, "rgba(255,220,170,0)");
      disk.addColorStop(0.14, `rgba(255,202,130,${0.45 * renderState.disk})`);
      disk.addColorStop(0.28, `rgba(255,145,62,${0.8 * renderState.disk})`);
      disk.addColorStop(0.52, `rgba(211,87,28,${0.24 * renderState.disk})`);
      disk.addColorStop(1, "rgba(16,8,6,0)");
      ctx.fillStyle = disk;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 5.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.setTransform(1, 0, 0, 1, centerX, centerY);
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "black";
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.95, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    },
  };
}
