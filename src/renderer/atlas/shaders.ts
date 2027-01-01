// Hand-crafted WebGL2 GLSL 300 es shaders for Yggdrasil Atlas (2D/3D Living Code City & Semantic Terrain).

export const BUILDING_VERT = `#version 300 es
precision highp float;

// Unit box centered on X/Z, resting at Y in [0, 1].
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;

// Per-instance attributes
layout(location = 2) in vec4 aCityXZWD;      // x, z, w, d
layout(location = 3) in vec2 aCityYH;        // baseY, h
layout(location = 4) in vec4 aTerrainXZWD;   // x, z, w, d
layout(location = 5) in vec2 aTerrainYH;     // baseY, h
layout(location = 6) in vec4 aColor;         // rgb, opacity
layout(location = 7) in vec4 aMeta;          // floors, hopDelay (-1 none), stateFlags, phase

uniform mat4 uViewProj;
uniform float uMorph;
uniform float uTime;
uniform float uDistrictScale;
uniform vec2 uHoverSelect;   // x = hoveredIndex, y = selectedIndex
uniform float uReducedMotion;

out vec3 vNormal;
out vec3 vWorldPos;
out vec3 vLocal;
out vec4 vColor;
out vec4 vMeta;
out float vHeight;
out float vInstanceId;
out float vFocus;

float ease(float t) {
  return t * t * (3.0 - 2.0 * t);
}

void main() {
  float m = ease(clamp(uMorph, 0.0, 1.0));
  vec4 xzwd = mix(aCityXZWD, aTerrainXZWD, m);
  vec2 yh = mix(aCityYH, aTerrainYH, m);
  // Lift buildings slightly mid-morph so transitions read as fluid flight.
  float hop = sin(m * 3.14159265) * (0.45 + 0.85 * aMeta.w);
  float baseY = yh.x * mix(uDistrictScale, 1.0, m) + hop;

  // Subtle breathing rise for active shockwave hits.
  float waveLift = 0.0;
  if (aMeta.y >= 0.0 && uReducedMotion < 0.5) {
    float wavePhase = uTime * 2.6 - aMeta.y * 0.45;
    waveLift = pow(max(0.0, sin(wavePhase)), 6.0) * 0.35;
  }

  float h = max(0.08, yh.y + waveLift);
  float id = float(gl_InstanceID);
  float isHover = abs(id - uHoverSelect.x) < 0.25 ? 1.0 : 0.0;
  float isSel = abs(id - uHoverSelect.y) < 0.25 ? 1.0 : 0.0;
  float swell = 1.0 + isSel * 0.14 + isHover * 0.08;

  vec3 local = vec3(aPos.x * xzwd.z * swell, aPos.y * h, aPos.z * xzwd.w * swell);
  vec3 world = vec3(xzwd.x + local.x, baseY + local.y, xzwd.y + local.z);

  vNormal = aNormal;
  vWorldPos = world;
  vLocal = aPos;
  vColor = aColor;
  vMeta = aMeta;
  vHeight = h;
  vInstanceId = id;
  vFocus = max(isSel * 2.0, isHover);

  gl_Position = uViewProj * vec4(world, 1.0);
}
`;

export const BUILDING_FRAG = `#version 300 es
precision highp float;

in vec3 vNormal;
in vec3 vWorldPos;
in vec3 vLocal;
in vec4 vColor;
in vec4 vMeta;
in float vHeight;
in float vInstanceId;
in float vFocus;

uniform vec3 uBgColor;
uniform vec3 uAccentColor;
uniform vec3 uInkColor;
uniform vec3 uSunDir;
uniform float uTime;
uniform float uFogStart;
uniform float uFogEnd;
uniform float uDark;
uniform float uSelectedFloor; // normalized 0..1, < 0 if none
uniform float uDetailMix;     // 0 far, 1 zoomed in
uniform float uReducedMotion;
uniform float uIsPlinth;

out vec4 fragColor;

void main() {
  vec3 n = normalize(vNormal);
  float ndl = max(0.0, dot(n, normalize(uSunDir)));
  float hemi = 0.5 + 0.5 * n.y;

  // Architectural matte ceramic (light) / observatory slate (dark).
  float shade = uIsPlinth > 0.5
    ? mix(0.92, 1.02, ndl * 0.4 + hemi * 0.6)
    : mix(0.62, 1.06, ndl * 0.64 + hemi * 0.36);
  // Top face slightly brighter for crisp 2D orthographic readability.
  if (n.y > 0.7 && uIsPlinth < 0.5) shade += uDark > 0.5 ? 0.08 : 0.05;

  // Contact ambient occlusion near building base (disabled on flat plinths).
  float ao = uIsPlinth > 0.5 ? 1.0 : mix(0.76, 1.0, smoothstep(0.0, 0.28, vLocal.y));
  shade *= ao;

  vec3 base = vColor.rgb;
  // Crisp screen-space derivative hairline outline (sharp on both tiny towers and wide plinths!).
  vec2 uv = abs(n.y) > 0.5 ? vLocal.xz + 0.5 : vec2(abs(n.x) > 0.5 ? vLocal.z + 0.5 : vLocal.x + 0.5, vLocal.y);
  vec2 fw = max(vec2(1e-4), fwidth(uv));
  vec2 distEdge = min(uv, 1.0 - uv) / fw;
  float edgeLine = 1.0 - smoothstep(0.45, 1.35, min(distEdge.x, distEdge.y));

  // Procedural symbol floor bands on vertical facades.
  float floors = max(1.0, vMeta.x);
  float floorCoord = vLocal.y * floors;
  float floorFw = max(1e-4, fwidth(floorCoord));
  float floorDist = min(fract(floorCoord), 1.0 - fract(floorCoord)) / floorFw;
  float facade = (1.0 - abs(n.y)) * (1.0 - uIsPlinth) * smoothstep(0.12, 0.75, uDetailMix);
  float bandMask = (1.0 - smoothstep(0.35, 1.15, floorDist)) * facade;

  // Subtle architectural louver windows on tall buildings when zoomed in.
  float winU = fract(uv.x * clamp(floors * 0.5, 2.0, 6.0));
  float windowLit = smoothstep(0.22, 0.28, winU) * (1.0 - smoothstep(0.72, 0.78, winU))
    * smoothstep(0.24, 0.3, fract(floorCoord)) * (1.0 - smoothstep(0.72, 0.8, fract(floorCoord)))
    * facade * smoothstep(1.2, 3.0, vHeight);

  vec3 col = base * shade;
  col = mix(col, mix(col * 0.68, uInkColor, 0.22), bandMask * 0.55);
  col += (uDark > 0.5 ? vec3(0.08, 0.10, 0.12) : vec3(0.07, 0.08, 0.09)) * windowLit * 0.45;

  // Crisp drafting outline on roofs, vertical edges, and district plinth borders.
  float outlineAlpha = uIsPlinth > 0.5 ? (uDark > 0.5 ? 0.35 : 0.28) : (uDark > 0.5 ? 0.26 : 0.24);
  col = mix(col, mix(uInkColor, base, 0.25), edgeLine * outlineAlpha);

  // Highlight selected symbol floor band directly on the building facade.
  if (vFocus > 1.5 && uSelectedFloor >= 0.0 && abs(n.y) < 0.5) {
    float floorWidth = 1.0 / max(1.0, floors);
    float dist = abs(vLocal.y - uSelectedFloor);
    float glow = 1.0 - smoothstep(floorWidth * 0.35, floorWidth * 0.65, dist);
    col = mix(col, mix(uAccentColor, vec3(1.0), 0.35), glow * 0.92);
  }

  // Hover / Selection crisp rim glow.
  if (vFocus > 0.5) {
    float lift = vFocus > 1.5 ? 0.18 : 0.10;
    col = mix(col, vec3(1.0), lift * (0.3 + 0.7 * edgeLine));
    col = mix(col, uAccentColor, edgeLine * (vFocus > 1.5 ? 0.95 : 0.65));
  }

  // Blast-radius shockwave luminous ring sweep.
  if (vMeta.y >= 0.0) {
    float wave = uReducedMotion > 0.5
      ? 0.55
      : 0.28 + 0.72 * pow(max(0.0, sin(uTime * 2.6 - vMeta.y * 0.45)), 4.0);
    float rim = max(edgeLine, smoothstep(0.78, 0.98, vLocal.y));
    col += mix(uAccentColor, vec3(1.0, 0.92, 0.78), 0.25) * wave * (0.14 + 0.26 * rim);
  }

  // Graceful atmospheric fog blending far skyscrapers into the drafting sheet.
  float camDist = length(vWorldPos.xz);
  float fog = smoothstep(uFogStart, uFogEnd, camDist);
  col = mix(col, uBgColor, fog * 0.26);

  fragColor = vec4(col, vColor.a);
}
`;

export const PICK_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 2) in vec4 aCityXZWD;
layout(location = 3) in vec2 aCityYH;
layout(location = 4) in vec4 aTerrainXZWD;
layout(location = 5) in vec2 aTerrainYH;

uniform mat4 uViewProj;
uniform float uMorph;
uniform float uDistrictScale;

flat out int vPickId;
out float vLocalY;

float ease(float t) { return t * t * (3.0 - 2.0 * t); }

void main() {
  float m = ease(clamp(uMorph, 0.0, 1.0));
  vec4 xzwd = mix(aCityXZWD, aTerrainXZWD, m);
  vec2 yh = mix(aCityYH, aTerrainYH, m);
  float h = max(0.08, yh.y);
  vec3 world = vec3(
    xzwd.x + aPos.x * xzwd.z,
    yh.x * mix(uDistrictScale, 1.0, m) + aPos.y * h,
    xzwd.y + aPos.z * xzwd.w
  );
  vPickId = gl_InstanceID + 1;
  vLocalY = clamp(aPos.y, 0.0, 0.999);
  gl_Position = uViewProj * vec4(world, 1.0);
}
`;

export const PICK_FRAG = `#version 300 es
precision highp float;

flat in int vPickId;
in float vLocalY;

out vec4 fragColor;

void main() {
  int r = vPickId & 255;
  int g = (vPickId >> 8) & 255;
  int b = (vPickId >> 16) & 255;
  fragColor = vec4(float(r) / 255.0, float(g) / 255.0, float(b) / 255.0, vLocalY);
}
`;

export const GROUND_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;

uniform mat4 uViewProj;

out vec2 vWorldXZ;

void main() {
  vWorldXZ = aPos;
  gl_Position = uViewProj * vec4(aPos.x, -0.04, aPos.y, 1.0);
}
`;

export const GROUND_FRAG = `#version 300 es
precision highp float;

in vec2 vWorldXZ;

uniform vec3 uBgColor;
uniform vec3 uGridColor;
uniform float uExtent;
uniform float uMorph;

out vec4 fragColor;

float gridLine(vec2 coord, float spacing, float width) {
  vec2 p = coord / spacing;
  vec2 g = abs(fract(p - 0.5) - 0.5) / max(vec2(1e-4), fwidth(p));
  float line = min(g.x, g.y);
  return 1.0 - smoothstep(0.0, width, line);
}

void main() {
  float fade = 1.0 - smoothstep(uExtent * 0.45, uExtent * 1.15, length(vWorldXZ));
  float minor = gridLine(vWorldXZ, 2.0, 1.0) * 0.25;
  float major = gridLine(vWorldXZ, 10.0, 1.15) * 0.55;
  float g = max(minor, major) * fade * (1.0 - uMorph * 0.55);
  vec3 col = mix(uBgColor, uGridColor, g);
  fragColor = vec4(col, 1.0);
}
`;

export const TERRAIN_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;

uniform mat4 uViewProj;
uniform float uMorph;

out vec3 vNormal;
out float vHeight;
out vec2 vXZ;

float ease(float t) { return t * t * (3.0 - 2.0 * t); }

void main() {
  float m = ease(clamp(uMorph, 0.0, 1.0));
  // Keep terrain strictly above the drafting ground plane once faded in so no skirt clips.
  float y = aPos.y * m + (m - 1.0) * 0.04 + 0.01;
  vNormal = normalize(mix(vec3(0.0, 1.0, 0.0), aNormal, m));
  vHeight = aPos.y;
  vXZ = aPos.xz;
  gl_Position = uViewProj * vec4(aPos.x, y, aPos.z, 1.0);
}
`;

export const TERRAIN_FRAG = `#version 300 es
precision highp float;

in vec3 vNormal;
in float vHeight;
in vec2 vXZ;

uniform vec3 uBgColor;
uniform vec3 uContourLow;
uniform vec3 uContourHigh;
uniform vec3 uSunDir;
uniform float uMorph;
uniform float uMaxHeight;
uniform float uExtent;

out vec4 fragColor;

void main() {
  float m = smoothstep(0.05, 0.6, uMorph);
  if (m <= 0.005) discard;
  float hNorm = clamp(vHeight / max(0.01, uMaxHeight), 0.0, 1.0);
  float ndl = max(0.0, dot(normalize(vNormal), normalize(uSunDir)));
  vec3 col = mix(uContourLow, uContourHigh, pow(hNorm, 0.72));
  col *= mix(0.72, 1.12, ndl);

  // Crisp topographic contour isolines (minor + bold major index rings) via screen-space derivatives.
  // Suppress isolines on completely flat ground where fwidth(band) -> 0 and fract(-0.5) == 0.5.
  float band = vHeight * 2.6;
  float bw = fwidth(band);
  float f = abs(fract(band - 0.5) - 0.5) / max(1e-4, bw);
  float slopeMask = smoothstep(0.003, 0.02, bw) * smoothstep(0.08, 0.25, vHeight);
  float minorContour = (1.0 - smoothstep(0.35, 1.35, f)) * slopeMask;
  float majorBand = vHeight * 0.65;
  float mbw = fwidth(majorBand);
  float fm = abs(fract(majorBand - 0.5) - 0.5) / max(1e-4, mbw);
  float majorContour = (1.0 - smoothstep(0.45, 1.65, fm)) * smoothstep(0.002, 0.015, mbw) * smoothstep(0.15, 0.4, vHeight);
  vec3 lineTint = mix(uContourHigh * 0.62, vec3(0.18, 0.28, 0.27), 0.35);
  col = mix(col, lineTint, max(minorContour * 0.38, majorContour * 0.72));

  float edgeFade = 1.0 - smoothstep(uExtent * 0.35, uExtent * 0.49, length(vXZ));
  if (edgeFade < 0.01) discard;
  col = mix(uBgColor, col, edgeFade);
  fragColor = vec4(col, m * 0.94 * edgeFade);
}
`;

export const ARC_VERT = `#version 300 es
precision highp float;

// Unit ribbon vertex: x = t in [0, 1], y = side in [-1, 1]
layout(location = 0) in vec2 aSeg;

// Per-instance arc endpoints in City and Terrain spaces
layout(location = 1) in vec3 aC0;
layout(location = 2) in vec3 aC1;
layout(location = 3) in vec3 aC2;
layout(location = 4) in vec3 aC3;
layout(location = 5) in vec3 aT0;
layout(location = 6) in vec3 aT1;
layout(location = 7) in vec3 aT2;
layout(location = 8) in vec3 aT3;
layout(location = 9) in vec4 aColorStart; // rgb, width
layout(location = 10) in vec4 aColorEnd;  // rgb, opacity
layout(location = 11) in vec4 aMeta;      // typeOnly, pulseSpeed, pulsePhase, activeMix

uniform mat4 uViewProj;
uniform vec2 uViewport;
uniform float uMorph;

out float vT;
out vec3 vColor;
out float vOpacity;
out float vTypeOnly;
out float vPulseSpeed;
out float vPulsePhase;
out float vActive;

float ease(float t) { return t * t * (3.0 - 2.0 * t); }

vec3 bezier(vec3 p0, vec3 p1, vec3 p2, vec3 p3, float t) {
  float u = 1.0 - t;
  return u * u * u * p0 + 3.0 * u * u * t * p1 + 3.0 * u * t * t * p2 + t * t * t * p3;
}

void main() {
  if (aColorEnd.a <= 0.005) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float m = ease(clamp(uMorph, 0.0, 1.0));
  vec3 p0 = mix(aC0, aT0, m);
  vec3 p1 = mix(aC1, aT1, m);
  vec3 p2 = mix(aC2, aT2, m);
  vec3 p3 = mix(aC3, aT3, m);

  float t = aSeg.x;
  float dt = 0.025;
  vec3 pos = bezier(p0, p1, p2, p3, t);
  vec3 posNext = bezier(p0, p1, p2, p3, min(1.0, t + dt));
  vec3 posPrev = bezier(p0, p1, p2, p3, max(0.0, t - dt));

  vec4 clip = uViewProj * vec4(pos, 1.0);
  vec4 clipNext = uViewProj * vec4(posNext, 1.0);
  vec4 clipPrev = uViewProj * vec4(posPrev, 1.0);

  vec2 ndc = clip.xy / max(1e-4, clip.w);
  vec2 ndcN = clipNext.xy / max(1e-4, clipNext.w);
  vec2 ndcP = clipPrev.xy / max(1e-4, clipPrev.w);
  vec2 tangent = normalize((ndcN - ndcP) * uViewport + vec2(1e-5, 0.0));
  vec2 normal = vec2(-tangent.y, tangent.x);

  float pxWidth = aColorStart.w * (1.0 + aMeta.w * 0.9);
  vec2 offset = normal * (aSeg.y * pxWidth * 0.5) / max(vec2(1.0), uViewport * 0.5) * clip.w;

  vT = t;
  vColor = mix(aColorStart.rgb, aColorEnd.rgb, t);
  vOpacity = aColorEnd.a;
  vTypeOnly = aMeta.x;
  vPulseSpeed = aMeta.y;
  vPulsePhase = aMeta.z;
  vActive = aMeta.w;

  gl_Position = vec4(clip.xy + offset, clip.z - 0.0004 * clip.w, clip.w);
}
`;

export const ARC_FRAG = `#version 300 es
precision highp float;

in float vT;
in vec3 vColor;
in float vOpacity;
in float vTypeOnly;
in float vPulseSpeed;
in float vPulsePhase;
in float vActive;

uniform float uTime;
uniform float uReducedMotion;

out vec4 fragColor;

void main() {
  float alpha = vOpacity;
  // Soft fade at arc feet so bundles merge gracefully into rooftops.
  alpha *= smoothstep(0.0, 0.06, vT) * (1.0 - smoothstep(0.94, 1.0, vT));

  // Subtle dashes for type-only imports.
  if (vTypeOnly > 0.5) {
    float dash = smoothstep(0.25, 0.35, fract(vT * 18.0));
    alpha *= mix(0.25, 1.0, dash);
  }

  vec3 col = vColor;
  // Traveling luminous pulse along active shockwave / trace / agent arcs.
  if (vPulseSpeed > 0.01 && uReducedMotion < 0.5) {
    float head = fract(uTime * vPulseSpeed + vPulsePhase);
    float d = head - vT;
    if (d < 0.0) d += 1.0;
    float comet = pow(max(0.0, 1.0 - d * 3.8), 2.4);
    col = mix(col, vec3(1.0), comet * 0.65);
    alpha = clamp(alpha + comet * 0.65 * (0.4 + 0.6 * vActive), 0.0, 1.0);
  }

  if (alpha < 0.01) discard;
  fragColor = vec4(col, alpha);
}
`;

// Translucent walls (advisory plan fences & forbidden boundary walls) and agent beacons.
export const FX_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aTransform; // cx, baseY, cz, yaw
layout(location = 2) in vec3 aScale;     // width, height, depth
layout(location = 3) in vec4 aColor;     // rgb, opacity
layout(location = 4) in vec2 aMeta;      // kind (0 wall, 1 diamond beacon, 2 ring), phase

uniform mat4 uViewProj;
uniform float uTime;
uniform float uReducedMotion;

out vec3 vLocal;
out vec4 vColor;
out vec2 vMeta;

void main() {
  float c = cos(aTransform.w);
  float s = sin(aTransform.w);
  vec3 p = aPos * aScale;
  if (aMeta.x > 0.5 && aMeta.x < 1.5 && uReducedMotion < 0.5) {
    float bob = sin(uTime * 3.2 + aMeta.y) * 0.25;
    p.y += bob;
    float spin = uTime * 1.4 + aMeta.y;
    float sc = cos(spin), ss = sin(spin);
    p.xz = vec2(p.x * sc - p.z * ss, p.x * ss + p.z * sc);
  }
  if (aMeta.x > 1.5 && uReducedMotion < 0.5) {
    float expand = 0.6 + fract(uTime * 0.7 + aMeta.y) * 1.6;
    p.xz *= expand;
  }
  vec3 rot = vec3(p.x * c - p.z * s, p.y, p.x * s + p.z * c);
  vec3 world = rot + aTransform.xyz;
  vLocal = aPos;
  vColor = aColor;
  vMeta = aMeta;
  gl_Position = uViewProj * vec4(world, 1.0);
}
`;

export const FX_FRAG = `#version 300 es
precision highp float;

in vec3 vLocal;
in vec4 vColor;
in vec2 vMeta;

uniform float uTime;
uniform float uReducedMotion;

out vec4 fragColor;

void main() {
  if (vMeta.x < 0.5) {
    // Glass architectural fence/boundary wall with bright top edge & diagonal hatch.
    float rim = smoothstep(0.84, 1.0, vLocal.y);
    float hatch = smoothstep(0.45, 0.55, abs(fract((vLocal.x + vLocal.y) * 3.0) - 0.5));
    float grad = mix(0.28, 0.08, vLocal.y);
    float alpha = vColor.a * (grad + rim * 0.85 + hatch * 0.09);
    vec3 col = mix(vColor.rgb, vec3(1.0), rim * 0.35);
    fragColor = vec4(col, alpha);
  } else if (vMeta.x < 1.5) {
    // Floating beacon diamond.
    float pulse = uReducedMotion > 0.5 ? 1.0 : 0.8 + 0.2 * sin(uTime * 4.0 + vMeta.y);
    fragColor = vec4(mix(vColor.rgb, vec3(1.0), 0.22), vColor.a * pulse);
  } else {
    // Expanding ground ripple ring.
    float r = length(vLocal.xz) * 2.0;
    float ring = smoothstep(0.66, 0.82, r) * (1.0 - smoothstep(0.88, 1.0, r));
    float life = uReducedMotion > 0.5 ? 0.65 : 1.0 - fract(uTime * 0.7 + vMeta.y);
    float alpha = ring * vColor.a * life;
    if (alpha < 0.01) discard;
    fragColor = vec4(vColor.rgb, alpha);
  }
}
`;
