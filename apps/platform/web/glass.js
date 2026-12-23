/* WorkThink 3090 WebGL2 Liquid Glass & Optical Distortion Wave (strict-CSP, zero React)
 * Liquid Glass UI https://github.com/bilalgursen/liquid-glass
 * Distortion Waves https://github.com/Jakubantalik/Libraries.dev
 *
 * MIT License
 *
 * Copyright (c) 2026 Bilal Abdullah Gürşen
 * Copyright (c) 2026 Jakub Antalik
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
(()=>{function At(t,e,{omega:a,zeta:i},r){let s=t.x-e;if(i>.9995){let c=t.v+a*s,h=Math.exp(-a*r);t.x=e+(s+c*r)*h,t.v=(t.v-a*c*r)*h}else{let c=a*Math.sqrt(1-i*i),h=(t.v+i*a*s)/c,w=Math.exp(-i*a*r),m=Math.cos(c*r),v=Math.sin(c*r),S=(s*m+h*v)*w;t.x=e+S,t.v=w*c*(h*m-s*v)-i*a*S}let d=Math.max(1,Math.abs(e)),l=Math.abs(t.x-e)<5e-4*d&&Math.abs(t.v)<.005*d;return l&&(t.x=e,t.v=0),!l}var Mn={amount:3.55,stack:3,select:.45,selectReach:1.6,selectSpread:1.2,selectLeave:.5,reach:1.65,spread:3,hold:.2,riseSpeed:60,fadeSpeed:5.5,spreadSpeed:5,cover:.9,coverUntil:.1,coverFadeSpeed:10,halo:.35},ge={line:1,band:.7,depth:.58,fall:1,soft:1,gain:1.8,dim:.65,under:.08,underFull:.24,reach:.55,reachMin:24,reachMax:96,near:.25,mid:.35,far:.4,bounce:.6,tint:1,fade:600},oa={...Mn,reach:.7,spread:.7,riseSpeed:24,coverUntil:.5},Gr={hold:.05,riseSpeed:90,fadeSpeed:11,spreadSpeed:10},_a={...Mn,stack:3.5,hold:.5},Yo={...oa,stack:_a.stack,hold:_a.hold},ct={on:!0,strength:.3,strengthDark:.16,press:1,size:.9,sizeMin:36,sizeMax:180,rise:.24,riseBounce:.2,fade:.42},Vt={press:{omega:16,zeta:.6},hoverX:{omega:17,zeta:.42},hoverY:{omega:12,zeta:.34},dropletOut:{omega:5,zeta:.72},dropletIn:{omega:13,zeta:.7},budBody:{omega:9,zeta:.6},budOut:{omega:10.8,zeta:.75},budIn:{omega:31.46,zeta:1},slide:{omega:14,zeta:.75},drag:{omega:40,zeta:.999}},Ce={on:!0,smallUntil:72,smallReach:4,smallReachPerPx:.15,reach:3,reachPerPx:.04,reachMax:10,resistance:.55,follow:.18,followPerPx:5e-4,release:.5,releaseBounce:.42,stretch:.5,stretchPerSpeed:7e-5,stretchPerDrift:5e-5,smallStretchMax:.2,stretchMax:.12,driftIn:12,driftOut:10},Bt={on:!0,reach:1.2,reachMin:2,reachMax:6,light:.07,lightFade:1};function ia(t){return Bt.on?Math.min(Math.max(Bt.reach*t,Bt.reachMin),Math.max(Bt.reachMin,Bt.reachMax)):0}var ra=new WeakSet;function za(t,e,a=.55){return e>0?Math.sign(t)*e*(1-1/(Math.abs(t)*a/e+1)):0}var yt=(t,e,a)=>t+(e-t)*a,F=(t,e=0,a=1)=>Math.max(e,Math.min(a,t)),It=(t,e,a)=>{let i=F((a-t)/(e-t));return i*i*(3-2*i)},Yt=(t,e,a)=>[yt(t[0],e[0],a),yt(t[1],e[1],a),yt(t[2],e[2],a)];var _r=t=>!!t&&t!=="transparent"&&!/rgba\(.*,\s*0\)$/.test(t)&&!/\/\s*0\)$/.test(t);function Kt(t){for(let e=t;e;e=e.parentElement){let a=getComputedStyle(e).backgroundColor;if(_r(a))return a}return getComputedStyle(document.documentElement).colorScheme.includes("dark")?"black":"white"}var Sn=120,Ua=["uDrops[0]","uDrops[1]","uDrops[2]","uDrops[3]"],zr=`#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }
`,Ur=`#version 300 es
precision highp float;
uniform sampler2D uWas, uNext;
uniform vec4 uMix;
out vec4 o;
void main() {
  vec2 st = gl_FragCoord.xy / vec2(textureSize(uNext, 0)) + uMix.xy;
  o = mix(textureLod(uWas, st, 0.0), texelFetch(uNext, ivec2(gl_FragCoord.xy), 0), uMix.z);
}
`,Or=`#version 300 es
precision highp float;
uniform vec2 uSize, uCenter, uHalf, uLightDir, uRoom;
uniform float uUnit, uDevicePx, uRadius, uBevel, uBodyX, uBand, uFieldRadius;
// The body's four corners, where they differ (GlassLens.corners): top left, top right, bottom
// right, bottom left. uCorners is their radius, uFieldCorners the radius the bend follows at each
// (as uRadius and uFieldRadius, which all four equal on every other glass).
uniform vec4 uCorners, uFieldCorners;
uniform vec3 uDrop;
// More droplets (GlassLens.droplets), four at most: centre, radius, bridge softness.
uniform vec4 uDrops[4];
uniform float uDropCount;
uniform vec4 uBlob;
uniform vec2 uBlobShape, uBlobNeck, uBlobFade;
uniform float uRim, uCaustic, uInner, uTopRefl, uTopBase, uRimWidth, uFresnel;
uniform float uShadow, uShadowSoft, uShadowOffset, uShadowFlush;
uniform float uLightMix, uEdgeClear;
uniform vec3 uSurface, uColor, uBorder;
uniform float uBorderWidth, uBorderAlpha;
// An outline (GlassLens.outline): its colour and opacity, and its width.
uniform vec4 uOutline;
uniform float uOutlineWidth;
uniform sampler2D uBack, uFront;
uniform float uTextured, uRefract, uMag, uDisp, uBlurCenter, uBlurEdge, uBlurShift, uFrost, uFrostBlur, uFrostMix;
uniform float uFrostEdge, uSaturation, uBendCurve, uEdgeBand;
uniform vec2 uRadial;
uniform vec4 uBezel;
uniform float uBezelShine;
uniform vec4 uGlow;
uniform vec2 uGlowHalo;
uniform float uGlowBlob;
uniform vec4 uLight;
uniform vec4 uBlobMat;
uniform vec4 uBlobLine;
uniform vec4 uBlobLook;
// The frost of large glass, worked out beforehand at a fraction of the size (FROST_PASS in the
// engine). uFrostPass.x: 0 = no such picture, the frost is worked out here as ever; 1 = this draw
// is that picture; 2 = this draw reads it. Then how many pixels one of its texels covers each
// way, and 1 / (that x the picture's size), to find a pixel in it.
uniform sampler2D uFrostPic;
uniform vec4 uFrostPass;
// How many halvings smaller the picture of the page was painted (BACK_SKIP in the engine): its
// mip levels are read that many lower.
uniform float uBackSkip;
uniform float uCssPx;
uniform sampler2D uAround;
uniform vec4 uAroundBox;
uniform float uAroundScale, uReach;
uniform vec4 uMirror, uSeen;
uniform vec2 uBounce;
uniform float uFall, uSoft;
uniform vec2 uUnder;
// The glass this one melts into (COHESION), up to four, in this glass's design units. uNear: centre
// (from the lens centre) and half size. uNearShape: corner radius, the radius its bend follows (as
// uFieldRadius), the bridge's softness, bevel. What the two share across the bridge: uNearTint
// (tint colour and how much of it covers clear glass, or the colour of tinted glass), uNearLine
// (rim line colour and opacity), uNearLook (bend, 1 = clear, rim line width, cursor light angle),
// uNearShade (shadow, its softness and offset, its design unit in this glass's), uNearMirror (as
// uMirror.z, uReach and uSoft, and how much it mirrors, \xD7 this glass's) and the light of a press,
// uNearGlow and uNearLight (as uGlow and uLight).
// uNearPair: 1 = that glass's canvas lies over this one's; how joined the two are (0 = apart, 1 =
// the bridge between them has some body: the light of a press on either fills both).
uniform float uNearCount;
uniform vec4 uNear[4], uNearShape[4], uNearTint[4], uNearLine[4], uNearLook[4], uNearShade[4], uNearMirror[4], uNearGlow[4], uNearLight[4];
uniform vec2 uNearPair[4];
// How far the light of a press runs into the glass it reaches before it has faded (\xD7 its half height).
uniform float uNearFade;
out vec4 outColor;

// design units -> texture uv (textures are uploaded flipped: top row at v = 1)
vec2 toUv(vec2 d) {
  vec2 q = d * uUnit;
  return clamp(vec2(q.x / uSize.x, 1.0 - q.y / uSize.y), vec2(0.0005), vec2(0.9995));
}
vec3 backdrop(vec2 st, float lod) {
  vec4 c = textureLod(uBack, st, max(lod - uBackSkip, 0.0));
  return c.rgb + (1.0 - c.a) * uSurface;
}
// What surrounds the glass (GlassLens.reflection), at a point of the canvas in design units and
// blurred over spread. Where the picture is empty, or there is none, it is the surface colour.
vec3 around(vec2 d, float spread) {
  vec2 st = clamp((d - uAroundBox.xy) / uAroundBox.zw, vec2(0.002), vec2(0.998));
  vec4 c = textureLod(uAround, vec2(st.x, 1.0 - st.y), log2(max(spread * uAroundScale, 1.0)));
  return c.rgb + (1.0 - c.a) * uSurface;
}
// Frosted glass: the backdrop under a gaussian blur of deviation sigma (design units),
// gathered from 32 taps on a golden-angle spiral out to 2.5 deviations. Each tap reads a
// mip about as wide as the gap between taps, so the frost stays smooth while the backdrop moves.
vec3 frosted(vec2 p, float sigma) {
  float lod = max(log2(sigma * 0.8 * uUnit) - 0.5, 0.0);
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 32; i++) {
    float f = float(i) + 0.5;
    float r = sqrt(f / 32.0) * 2.5 * sigma;
    float a = f * 2.39996323;
    float w = exp(-0.5 * r * r / (sigma * sigma));
    sum += backdrop(toUv(p + r * vec2(cos(a), sin(a))), lod) * w;
    total += w;
  }
  return sum / total;
}
// The sharp bend: the backdrop at p pushed by bend, its colours split slightly.
vec3 bent(vec2 p, vec2 bend, float split, float lod) {
  return vec3(
    backdrop(toUv(p + bend * (1.0 + split)), lod).r,
    backdrop(toUv(p + bend), lod).g,
    backdrop(toUv(p + bend * (1.0 - split)), lod).b);
}
float roundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
// The body: a rounded box with a radius of its own in each corner. (The four distances agree
// where the quadrants meet: away from a corner, a rounded box does not depend on its radius.)
float bodyRect(vec2 p, vec4 r) {
  return roundRect(p, uHalf, p.x < 0.0 ? (p.y < 0.0 ? r.x : r.w) : (p.y < 0.0 ? r.y : r.z));
}
float melt(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (a - b) / k, 0.0, 1.0);
  return mix(a, b, h) - k * h * (1.0 - h);
}
// The glass shape: a pill body, smoothly unioned with a separating droplet.
float bodyShape(vec2 p) {
  float body = bodyRect(p - vec2(uBodyX, 0.0), uCorners);
  if (uDrop.y > 0.0) {
    float d = length(p - vec2(uDrop.x, 0.0)) - uDrop.y;
    float k = max(uDrop.z, 1e-3);
    float h = clamp(0.5 + 0.5 * (d - body) / k, 0.0, 1.0);
    body = mix(d, body, h) - k * h * (1.0 - h);
  }
  // A row of droplets: each melts into the body and the droplets before it, so they leave as a chain.
  for (int i = 0; i < 4; i++) {
    if (float(i) >= uDropCount) break;
    body = melt(length(p - uDrops[i].xy) - uDrops[i].z, body, max(uDrops[i].w, 1e-3));
  }
  return body;
}
// ...and with the optional second box (uBlobShape.y = its bridge softness, 0 = none).
float blobSoft(vec2 p) {
  float k = uBlobShape.y;
  if (uBlobNeck.y > 0.0) {
    float n = (p.x - uBlobNeck.x) / uBlobNeck.y;
    // A peaked falloff: as the softness drops, the bridge thins into a thread before it breaks.
    k *= exp(0.2 - sqrt(n * n + 0.04));
  }
  // On a small body the bridge belongs to the side that faces the second box: towards the far
  // edge the softness fades out (uBlobFade: how much, and how far in), or it raises a ridge there.
  if (uBlobFade.x > 0.0) {
    float back = smoothstep(-uHalf.y, -uHalf.y + 2.0 * uHalf.y * max(uBlobFade.y, 0.01), p.y * sign(uBlob.y));
    k *= mix(1.0, back, uBlobFade.x);
  }
  return max(k, 1e-3);
}
// The glass's own shape: the body, its droplet and its blob.
float selfShape(vec2 p) {
  float s = bodyShape(p);
  if (uBlobShape.y <= 0.0) return s;
  return melt(roundRect(p - uBlob.xy, uBlob.zw, uBlobShape.x), s, blobSoft(p));
}
// A glass this one melts into (COHESION): a rounded box.
float nearBox(int i, vec2 p) {
  return roundRect(p - uNear[i].xy, uNear[i].zw, uNearShape[i].x);
}
// The shape: its own, melted into every glass within reach.
float shape(vec2 p) {
  float s = selfShape(p);
  for (int i = 0; i < 4; i++) {
    if (float(i) >= uNearCount) break;
    s = melt(nearBox(i, p), s, max(uNearShape[i].z, 1e-3));
  }
  return s;
}
// What casts the drop shadow: the body alone once a blob has a glass of its own.
float caster(vec2 p) {
  return uBlobShape.y > 0.0 && uBlobLine.z > 0.5 ? bodyShape(p) : shape(p);
}
// The body with corners at least as round as the bend is deep (see uBand in main).
float field(vec2 p) {
  float f = bodyRect(p - vec2(uBodyX, 0.0), uFieldCorners);
  if (uBlobShape.y > 0.0) f = melt(roundRect(p - uBlob.xy, uBlob.zw, uBlobShape.x), f, blobSoft(p));
  for (int i = 0; i < 4; i++) {
    if (float(i) >= uNearCount) break;
    f = melt(roundRect(p - uNear[i].xy, uNear[i].zw, uNearShape[i].y), f, max(uNearShape[i].z, 1e-3));
  }
  return f;
}
// The reference darkens linear colour; on sRGB values the same factor is k^(1/2.2).
float dim(float k) { return pow(clamp(k, 0.0, 1.0), 1.0 / 2.2); }
vec3 dim(vec3 k) { return pow(clamp(k, 0.0, 1.0), vec3(1.0 / 2.2)); }
float height(vec2 p, float bevel) {
  float t = pow(clamp(-shape(p) / bevel, 0.0, 1.0), 1.0 / 1.4);
  return sqrt(1.0 - (1.0 - t) * (1.0 - t));
}
// Radial bend (the SVG card's): towards the centre, strongest at the rim, fading over the
// half size. uRadial is the full bend per axis (design units); uEdgeBand / 0.35 = bendDepth.
float radialRatio(float d) {
  return clamp(1.0 - abs(d) / (min(uHalf.x, uHalf.y) * uEdgeBand / 0.35), 0.0, 1.0);
}
// d = shape(q): the caller has it already.
vec2 radialBend(vec2 q, float d) {
  vec2 c = q - vec2(uBodyX, 0.0);
  float k = pow(radialRatio(d), uBendCurve) * smoothstep(1.5 * uCssPx, -0.5 * uCssPx, d);
  return -c / max(length(c), 1e-4) * k * uRadial;
}
// Frost after the bend: every tap is bent on its own, and taps outside the glass are left
// out (the SVG filter saw nothing beyond the card), so the rim keeps its colour.
vec3 frostedRadial(vec2 q, float dq, float sigma) {
  float lod = max(log2(sigma * 0.8 * uUnit) - 0.5, 0.0);
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 32; i++) {
    float f = float(i) + 0.5;
    float r = sqrt(f / 32.0) * 2.5 * sigma;
    float a = f * 2.39996323;
    vec2 t = q + r * vec2(cos(a), sin(a));
    // One shape per tap: it masks the tap and bends it.
    float dt = shape(t);
    float w = exp(-0.5 * r * r / (sigma * sigma)) * step(dt, 0.0);
    sum += backdrop(toUv(uCenter + t + radialBend(t, dt)), lod) * w;
    total += w;
  }
  return total > 1e-4 ? sum / total : backdrop(toUv(uCenter + q + radialBend(q, dq)), lod);
}
// How much of the frost this deep in the glass is read from the picture (0 = worked out here).
// Within four of the picture's texels of the rim it is worked out in full: it changes too fast
// there for a smaller picture. The picture fades in over the inner half of that band.
float frostDeep(float d) {
  if (uFrostPass.x < 1.5) return 0.0;
  float band = 4.0 * uFrostPass.y * uDevicePx;
  return 1.0 - smoothstep(-band, -0.5 * band, d);
}
vec3 frostPicture() {
  return texture(uFrostPic, gl_FragCoord.xy * uFrostPass.zw).rgb;
}

void main() {
  // The frost's own pass draws one texel for every uFrostPass.y pixels each way, and a little
  // past the rim, so that a pixel on the rim finds its neighbours in the picture.
  bool pre = uFrostPass.x > 0.5 && uFrostPass.x < 1.5;
  vec2 fc = pre ? gl_FragCoord.xy * uFrostPass.y : gl_FragCoord.xy;
  float frostReach = pre ? 1.0 + 2.0 * uFrostPass.y * uDevicePx : 1.0;
  vec2 px = vec2(fc.x, uSize.y - fc.y);
  vec2 local = px / uUnit - uCenter;
  float dist = shape(local);

  // Melted into other glass (COHESION), both canvases draw one body: each its own side of the line
  // where the two glasses are as near (side: how much nearer the nearest neighbour is here). What
  // the look depends on is shared across the bridge: a neighbour takes r / (1 + \u03A3 r) of it, none
  // deep in this glass, half on that line, all of it deep in its own glass. Both canvases work out
  // the same values on the line, so it does not show. Without neighbours, each is this glass's own.
  float side = -1.0;
  float share = 1.0;
  float mine = dist;
  float nearTotal = 1.0;
  float nearT[4] = float[4](0.0, 0.0, 0.0, 0.0);
  float nearD[4] = float[4](0.0, 0.0, 0.0, 0.0);
  float scale = 1.0;
  float bevel = uBevel;
  float refract = uRefract;
  float blurShift = uBlurShift;
  float shadowAmount = uShadow;
  float shadowSoft = uShadowSoft;
  float shadowOffset = uShadowOffset;
  float ny = local.y / uHalf.y;
  float nx = (local.x - uBodyX) / uHalf.x;
  float ly = local.y;
  vec2 lightDir = uLightDir;
  vec3 lineColor = uBorder;
  float lineAlpha = step(1e-4, uBorderWidth) * uBorderAlpha;
  float lineWidth = uBorderWidth;
  vec3 mirrorShape = vec3(uMirror.z, uReach, uSoft);
  float glowNear = 0.0;
  float lightNear = 0.0;
  float ownLight = 1.0;
  if (uNearCount > 0.0) {
    mine = selfShape(local);
    float nearest = 1e9;
    float sumScale = 1.0;
    float sumBevel = uBevel;
    float sumRefract = uRefract;
    vec3 sumShadow = vec3(uShadow, uShadowSoft, uShadowOffset);
    vec3 sumPlace = vec3(ny, nx, ly);
    vec2 sumDir = uLightDir;
    vec3 sumLine = uBorder * lineAlpha;
    float sumAlpha = lineAlpha;
    float sumWidth = uBorderWidth * lineAlpha;
    vec3 sumMirror = mirrorShape;
    float apartAll = 0.0;
    float glowJoined = 0.0;
    float lightJoined = 0.0;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      float d = nearBox(i, local);
      nearD[i] = d;
      nearest = min(nearest, d);
      // How far this point has gone over to the neighbour: 0 to 1 across the bridge's softness.
      float t = clamp(0.5 + (mine - d) / max(uNearShape[i].z, 1e-3), 0.0, 1.0);
      nearT[i] = t;
      float r = t / max(1.0 - t, 1e-4);
      nearTotal += r;
      vec4 n = uNear[i];
      sumScale += r * uNearShade[i].w;
      sumBevel += r * uNearShape[i].w;
      sumRefract += r * uNearLook[i].x;
      sumShadow += r * uNearShade[i].xyz;
      sumPlace += r * vec3((local.y - n.y) / n.w, (local.x - n.x) / n.z, local.y - n.y);
      sumDir += r * vec2(cos(uNearLook[i].w), sin(uNearLook[i].w));
      float a = uNearLine[i].w;
      sumLine += r * a * uNearLine[i].rgb;
      sumAlpha += r * a;
      sumWidth += r * a * uNearLook[i].z;
      sumMirror += r * uNearMirror[i].xyz;
      // The light of a press on either glass: shared like the rest while they are apart, and all of
      // it everywhere once they are joined, so it runs on through the whole body.
      // ...fading as it goes deeper into this glass from the line between them, as a reflection would.
      float join = uNearPair[i].y * exp(-max(d - mine, 0.0) / max(uHalf.y * uNearFade, 0.5));
      float apart = r * (1.0 - join);
      apartAll += apart;
      vec2 gd = (local - uNearGlow[i].xy) / max(uNearGlow[i].z, 1.0);
      float glow = uNearGlow[i].w * exp(-dot(gd, gd));
      float light = uNearLight[i].w * max(1.0 - length(local - uNearLight[i].xy) / max(uNearLight[i].z, 1e-3), 0.0);
      glowNear += apart * glow;
      lightNear += apart * light;
      glowJoined += join * glow;
      lightJoined += join * light;
    }
    side = mine - nearest;
    share = clamp(0.5 - side / (4.0 * uDevicePx), 0.0, 1.0);
    // Lengths built into the look (in design units) follow the shared design unit.
    scale = sumScale / nearTotal;
    bevel = sumBevel / nearTotal;
    refract = sumRefract / nearTotal;
    blurShift = uBlurShift + log2(max(scale, 1e-3));
    shadowAmount = sumShadow.x / nearTotal;
    shadowSoft = sumShadow.y / nearTotal;
    shadowOffset = sumShadow.z / nearTotal;
    ny = sumPlace.x / nearTotal;
    nx = sumPlace.y / nearTotal;
    ly = sumPlace.z / nearTotal;
    if (dot(sumDir, sumDir) > 1e-6) lightDir = normalize(sumDir);
    lineAlpha = sumAlpha / nearTotal;
    if (sumAlpha > 1e-4) {
      lineColor = sumLine / sumAlpha;
      lineWidth = sumWidth / sumAlpha;
    }
    mirrorShape = sumMirror / nearTotal;
    glowNear = glowNear / nearTotal + glowJoined;
    lightNear = lightNear / nearTotal + lightJoined;
    ownLight = 1.0 - apartAll / nearTotal;
  }

  // Drop shadow: tight + ambient, kept near the glass, faded before the canvas edge.
  float vFade = smoothstep(-0.1, 0.9, ny) * 0.92 + 0.08;
  // (uShadowFlush: the shadow is whole from the edge on, with no lighter band between it and the glass.)
  float outside = mix(smoothstep(-4.0 * scale, 14.0 * scale, dist), 1.0, uShadowFlush);
  float near = 1.0 - smoothstep(-6.0 * scale, shadowSoft, caster(local - vec2(0.0, shadowOffset)));
  float far = 1.0 - smoothstep(-10.0 * scale, shadowSoft * 1.5, caster(local - vec2(0.0, shadowOffset * 1.6)));
  // (uRoom: what the canvas keeps at its sides and top for the glass alone. The shadow ends before it.)
  float border = min(min(px.x - uRoom.x, px.y - uRoom.y), min(uSize.x - px.x - uRoom.x, uSize.y - px.y));
  float sh = clamp((near + far) * shadowAmount * vFade * outside, 0.0, 0.85) * smoothstep(0.0, 14.0, border);
  // One glass over the other, the upper one's shadow falls across the line between the two, onto
  // the lower one's side, and the shared place (ny) there says "above my middle: no shadow": the
  // shadow would stop at the line. So stacked glasses each cast their own shadow whole, on both
  // sides of the line, as two that have not melted do (see share below). stacked: 0 for glasses
  // side by side, where nothing of this is done, to 1 for one right over the other.
  float stacked = 0.0;
  if (uNearCount > 0.0) {
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      vec4 n = uNear[i];
      float gapX = abs(n.x - uBodyX) - uHalf.x - n.z;
      float gapY = abs(n.y) - uHalf.y - n.w;
      stacked = max(stacked, smoothstep(0.0, 1.0, (gapY - gapX) / max(min(uHalf.y, n.w), 1e-3)));
    }
    if (stacked > 0.0) {
      bool alone = uBlobShape.y > 0.0 && uBlobLine.z > 0.5;
      vec2 nearAt = local - vec2(0.0, uShadowOffset);
      vec2 farAt = local - vec2(0.0, uShadowOffset * 1.6);
      float ownNear = 1.0 - smoothstep(-6.0, uShadowSoft, alone ? bodyShape(nearAt) : selfShape(nearAt));
      float ownFar = 1.0 - smoothstep(-10.0, uShadowSoft * 1.5, alone ? bodyShape(farAt) : selfShape(farAt));
      float ownFade = smoothstep(-0.1, 0.9, local.y / uHalf.y) * 0.92 + 0.08;
      float ownOutside = mix(smoothstep(-4.0, 14.0, mine), 1.0, uShadowFlush);
      float own = clamp((ownNear + ownFar) * uShadow * ownFade * ownOutside, 0.0, 0.85) * smoothstep(0.0, 14.0, border);
      sh = mix(sh, own, stacked);
    }
  }
  vec4 outsideCol = vec4(0.0, 0.0, 0.0, 1.0 - dim(1.0 - sh));

  // Glow (see below): its strength here. It stays inside the glass unless a halo is asked for
  // (uGlowHalo: 1 = around the body, 2 = around the blob; and how much).
  float glowAt = 0.0;
  if (uGlow.w > 0.0) {
    vec2 gd = (local - uGlow.xy) / max(uGlow.z, 1.0);
    glowAt = uGlow.w * exp(-dot(gd, gd));
    if (uGlowHalo.x > 0.5) {
      // Past that edge it brightens the page the same way: the page's own colour at its
      // brightest, laid over just thick enough to lift the surface colour to L^(1 / (1 + halo)).
      float edgeDist = uGlowHalo.x > 1.5 ? roundRect(local - uBlob.xy, uBlob.zw, uBlobShape.x) : bodyRect(local - vec2(uBodyX, 0.0), uCorners);
      float halo = glowAt * uGlowHalo.y * exp(-max(edgeDist, 0.0) / 28.0) * smoothstep(0.0, 14.0, border);
      float pageL = max(dot(uSurface, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
      float pageMax = max(max(uSurface.r, uSurface.g), uSurface.b);
      float cover = clamp((pow(pageL, 1.0 / (1.0 + halo)) / pageL - 1.0) * pageMax / max(1.0 - pageMax, 1e-3), 0.0, 1.0);
      outsideCol = vec4(uSurface / max(pageMax, 1e-3) * cover, cover + outsideCol.a * (1.0 - cover));
    }
  }

  // Outside the glass the shadow (and the halo) is the whole pixel: about half of every canvas
  // stops here, before the bevel, the bend and the light are worked out.
  float aa = max(fwidth(dist), 1e-4);
  float mask = 1.0 - smoothstep(-aa, aa, dist);
  // Past the line, the neighbour's own canvas draws the body: here only this glass's share of the
  // shadow the two cast together. Along the line the two canvases cross-fade over a few px: the
  // one beneath draws its glass a little past the line, and the one above fades in over it, so
  // what little the two pictures differ by (each blurs its own picture of the page) does not show
  // as a line. cover: how much of the glass this canvas draws here.
  float cover = 1.0;
  if (uNearCount > 0.0) {
    // (Stacked, each casts its own shadow on both sides: see stacked above.)
    outsideCol *= stacked > 0.0 ? mix(share, 1.0, stacked) : share;
    float fade = 4.0 * uCssPx;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      float s = mine - nearD[i];
      if (uNearPair[i].x > 0.5) cover *= step(s, fade + 2.0 * uDevicePx);
      else cover *= smoothstep(fade, -fade, s);
    }
    if (cover <= 0.0 && !pre) {
      outColor = outsideCol * (1.0 - mask);
      return;
    }
  }
  if (mask <= 0.0 && !pre) {
    outColor = outsideCol;
    return;
  }

  // The lighting belongs to the body. A melted blob takes none of it (no reflection, inner
  // shading, rim light or caustic): its face stays flat, and the light fades out where it begins.
  float lit = 1.0;
  if (uBlobShape.y > 0.0) lit = 1.0 - smoothstep(-2.0, 8.0, bodyRect(local - vec2(uBodyX, 0.0), uCorners));
  // A blob with a glass of its own: its tint, frost and bend take over where the light leaves.
  float own = (1.0 - lit) * uBlobLine.z;
  float frostCover = mix(uFrost, uBlobMat.x, own);
  float frostBlur = mix(uFrostBlur, uBlobMat.y, own);
  float bendCurve = mix(uBendCurve, uBlobMat.z, own);
  float edgeBand = mix(uEdgeBand, uBlobMat.w, own);

  // Surface normal from the bevel height field.
  float e = 1.25 * scale;
  float h = height(local, bevel);
  vec2 grad = vec2(height(local + vec2(e, 0.0), bevel) - h, height(local + vec2(0.0, e), bevel) - h) / e;
  vec3 normal = normalize(vec3(-grad * 42.0 * scale, 1.0));
  float depth = clamp(1.0 - h, 0.0, 1.0);
  float edge = 1.0 - smoothstep(0.0, bevel * edgeBand, -dist);
  vec2 dir = normalize(vec2(shape(local + vec2(e, 0.0)) - dist, shape(local + vec2(0.0, e)) - dist) + 1e-6);

  vec3 glass;
  if (uTextured > 0.5 && uBezel.x > 0.0) {
    // Bezel bend (Glisse's optics, MIT). uBezel: the bevel's width, the pull at the very edge
    // (design units), the zoom, and how far apart the colours are read along the pull.
    // The way in from the rim turns smoothly round each corner: that of a shape whose corners
    // are at least as round as the bevel is wide (the field; see uFieldRadius).
    float fd = field(local);
    vec2 way = normalize(vec2(field(local + vec2(e, 0.0)) - fd, field(local + vec2(0.0, e)) - fd) + 1e-6);
    float x = clamp(-dist / uBezel.x, 0.0, 1.0);
    float pull = uBezel.y * (1.0 - sqrt((2.0 - x) * x));
    vec2 middle = uCenter + vec2(uBodyX, 0.0);
    vec2 base = middle + (local - vec2(uBodyX, 0.0)) / uBezel.z - way * pull;
    vec2 spread = way * pull * uBezel.w;
    // (Read apart by under a fifth of a device px, the colours are one reading.)
    bool split = dot(spread, spread) * uUnit * uUnit >= 0.04;
    if (frostBlur > 0.0 && dist < frostReach) {
      // Frosted: each colour gathers its own patch, where the weight of its readings lies.
      // (Deep in large glass it is read from the frost's own picture, as on every other bend.)
      float deep = frostDeep(dist);
      vec3 frost = deep > 0.0 ? frostPicture() : vec3(0.0);
      if (deep < 1.0) {
        vec3 here = split
          ? vec3(frosted(base + spread * 0.7778, frostBlur).r, frosted(base, frostBlur).g, frosted(base - spread * 0.7778, frostBlur).b)
          : frosted(base, frostBlur);
        frost = mix(here, frost, deep);
      }
      if (pre) {
        outColor = vec4(frost, 1.0);
        return;
      }
      glass = frost;
    } else if (split) {
      // Seven readings along the bend: red weighted to the far end, blue to the near, green
      // between, each as soft as the readings are apart, so the colours run into each other.
      float wide = max(log2(max(length(spread) * uUnit / 3.0, 1.0)), 0.0);
      vec3 a = backdrop(toUv(base + spread), wide);
      vec3 b = backdrop(toUv(base + spread * 0.6667), wide);
      vec3 c = backdrop(toUv(base + spread * 0.3333), wide);
      vec3 d = backdrop(toUv(base), wide);
      vec3 f = backdrop(toUv(base - spread * 0.3333), wide);
      vec3 g = backdrop(toUv(base - spread * 0.6667), wide);
      vec3 k = backdrop(toUv(base - spread), wide);
      glass = vec3(
        (a.r + b.r * 0.6667 + c.r * 0.3333) * 0.5,
        (b.g * 0.3333 + c.g * 0.6667 + d.g + f.g * 0.6667 + g.g * 0.3333) / 3.0,
        (f.b * 0.3333 + g.b * 0.6667 + k.b) * 0.5);
    } else {
      glass = backdrop(toUv(base), 0.0);
    }
    if (uSaturation != 1.0) glass = max(mix(vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), glass, uSaturation), 0.0);
  } else if (uTextured > 0.5 && (uRadial.x > 0.0 || uRadial.y > 0.0)) {
    // Radial bend, then frost: the old SVG card's rim.
    float ratio = radialRatio(dist);
    float sharpLod = max(uBlurShift, 0.0);
    if (uFrostBlur > 0.0 && dist < frostReach) {
      float deep = frostDeep(dist);
      vec3 frost = deep > 0.0 ? frostPicture() : vec3(0.0);
      if (deep < 1.0) frost = mix(frostedRadial(local, dist, uFrostBlur * mix(1.0, uFrostEdge, pow(ratio, 1.3))), frost, deep);
      if (pre) {
        outColor = vec4(frost, 1.0);
        return;
      }
      glass = uFrostMix < 1.0 ? mix(bent(uCenter + local, radialBend(local, dist), uDisp * 0.35, sharpLod), frost, uFrostMix) : frost;
    } else {
      glass = bent(uCenter + local, radialBend(local, dist), uDisp * 0.35, sharpLod);
    }
    if (uSaturation != 1.0) glass = max(mix(vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), glass, uSaturation), 0.0);
  } else if (uTextured > 0.5) {
    // Refraction: magnify the middle, bend inwards at the rim, split colours slightly.
    // A lens with square corners (uBand > 0) bends deeper than its corner radius. The
    // bend then follows a shape whose corners are at least that round: on the real
    // shape its direction would break along the diagonals. Mask and light keep the real shape.
    float bendEdge = edge;
    vec2 bendDir = dir;
    if (uBand > 0.0) {
      float fd = field(local);
      bendDir = normalize(vec2(field(local + vec2(e, 0.0)) - fd, field(local + vec2(0.0, e)) - fd) + 1e-6);
      bendEdge = 1.0 - smoothstep(0.0, uBand, -fd);
    }
    vec2 magnified = local / (uMag * h + 1.0);
    vec2 bend = -bendDir * refract * pow(bendEdge, bendCurve);
    float split = uDisp * 0.35 * (1.0 - own);
    float lod = max(mix(uBlurCenter, uBlurEdge, pow(bendEdge, 1.3)) + blurShift, 0.0);
    vec2 at = uCenter + magnified;
    if (frostBlur > 0.0 && dist < frostReach) {
      // Frosted (inside the glass only: outside, nothing of it shows). The frost hides the
      // colour split, so one bent point is enough; uFrostMix lets the sharp bend show through.
      float deep = frostDeep(dist);
      vec3 frost = deep > 0.0 ? frostPicture() : vec3(0.0);
      if (deep < 1.0) frost = mix(frosted(at + bend, frostBlur * mix(1.0, uFrostEdge, pow(bendEdge, 1.3))), frost, deep);
      if (pre) {
        outColor = vec4(frost, 1.0);
        return;
      }
      glass = uFrostMix < 1.0 ? mix(bent(at, bend, split, lod), frost, uFrostMix) : frost;
    } else {
      glass = bent(at, bend, split, lod);
    }
    // Vibrancy: what shows through, more (or less) saturated; a blob's own glass has its own.
    float vivid = mix(uSaturation, uBlobLook.w, own);
    if (vivid != 1.0) glass = max(mix(vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), glass, vivid), 0.0);
  } else {
    // Tinted glass: its own colour in the middle, thinning towards the rim.
    glass = mix(uSurface, uColor, 1.0 - edge * uEdgeClear);
  }

  // (The frost's own pass ends here: where there is no frost, its picture is empty.)
  if (pre) {
    outColor = vec4(0.0);
    return;
  }

  // Top reflection.
  float top = ((1.0 - smoothstep(-0.05, 0.75, ny)) * (1.0 - nx * 0.12) * uTopRefl * 0.6 + uTopBase) * lit;
  vec3 topDim = dim(1.0 - vec3(1.0, 1.0, 0.72) * top);
  glass *= topDim;
  vec3 seenThrough = glass;

  // Frosted resting state: a still lens is the flat highlight colour.
  glass = mix(glass, mix(uColor, uBlobLook.rgb, own), frostCover * step(0.5, uTextured));
  // Melted into a neighbour (COHESION), the glass turns into that one's tint or colour across the
  // bridge. Clear glass beside tinted turns all the way by the line, for the tinted side cannot
  // draw what lies behind: that one keeps its own look, and the clear side meets it there.
  float mirrorShare = 1.0;
  if (uNearCount > 0.0) {
    vec3 sumLook = glass;
    float sumW = 1.0;
    float sumMirrors = 1.0;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      bool clearNear = uNearLook[i].y > 0.5;
      float t = clearNear == (uTextured > 0.5) ? nearT[i] : (clearNear ? 0.0 : min(1.0, 2.0 * nearT[i]));
      float w = t / max(1.0 - t, 1e-4);
      vec3 look = clearNear ? mix(seenThrough, uNearTint[i].rgb, uNearTint[i].a) : mix(uSurface, uNearTint[i].rgb, 1.0 - edge * uEdgeClear) * topDim;
      sumLook += w * look;
      sumW += w;
      sumMirrors += w * uNearMirror[i].w;
    }
    glass = sumLook / sumW;
    // What it mirrors is shared the same way: towards tinted glass, which mirrors nothing, it fades
    // out. Each canvas mirrors its own picture of the surroundings, so the mirror fades out across
    // the bridge too, to nothing on the line: the middle of one body mirrors nothing anyway.
    mirrorShare = sumMirrors / sumW;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      mirrorShare *= 1.0 - 4.0 * nearT[i] * (1.0 - nearT[i]);
    }
  }

  // Inner shading: just inside the rim, a wide band on the left, a deep ring.
  float up = clamp(-dir.y, 0.0, 1.0);
  float right = clamp(dir.x, 0.0, 1.0);
  float left = clamp(-dir.x, 0.0, 1.0);
  float down = clamp(dir.y, 0.0, 1.0);
  float inner = uInner * lit;
  float innerBand = smoothstep(bevel * -0.19, bevel * -0.024, dist);
  glass *= dim(1.0 - innerBand * (up + left * 0.6 + right * 0.3 + down * 0.15) * inner * 2.2);
  float deepBand = smoothstep(bevel * -0.73, bevel * -0.13, dist);
  glass *= dim(1.0 - deepBand * left * inner * 2.0);
  float hx = (dist + bevel * 0.45) / (bevel * 0.26);
  float ring = exp(-hx * hx);
  glass *= dim(1.0 - ring * (right * 0.9 + up * 0.5 + left * 0.4 + down * 0.3) * inner * 1.5);

  // Rim light + fresnel; leans a little towards the cursor when there is one.
  float fresnel = pow(clamp(1.0 - normal.z, 0.0, 1.0), 6.0);
  float rimW = max(uDevicePx * 1.1, scale) * uRimWidth;
  float rimLine = 1.0 - smoothstep(0.0, rimW * 1.6, abs(dist + rimW * 1.8));
  float fall = exp(-(ly / (30.0 * scale)) * (ly / (30.0 * scale)));
  float studio = right * right * fall * 0.9 + down * down * 0.2 + left * left * 0.55;
  float lightCos = dot(dir, lightDir);
  float facing = clamp(lightCos, 0.0, 1.0);
  float away = clamp(-lightCos, 0.0, 1.0);
  float aimed = facing * facing * 0.9 + away * away * 0.55;
  float lean = uLightMix * 0.4;
  float rimDir = mix(studio, aimed, lean);
  float front = mix(right, facing, lean);
  float back = mix(left, away, lean);
  // What this point of the glass mirrors. The bevel is a curved mirror: its very edge looks far
  // out, the way the rim faces there, and the look shortens with depth, down to nothing at the
  // band's inner end (uMirror.z). So a neighbour's picture is squeezed into the rim, deepest
  // where it is nearest and thinner as the rim turns away from it: a crescent on a round glass,
  // on a pill a band that tapers round the ends. Each point gathers a soft patch of the
  // surroundings (uSoft wide) at three places along its look, so the picture has no hard edge.
  // What the glass lies on is gathered the same way on the rim's inner side, as far in as the
  // look goes out (no further than the glass's shorter half): the mirror shows what differs from
  // that, so a picture the glass lies on is not taken for a neighbour. It counts once it differs
  // from the page's surface by more than a neighbour's colour can reach in through those soft
  // patches (uUnder: from where, and where in full): on a plain page it is the surface itself.
  float into = clamp(-dist / mirrorShape.x, 0.0, 1.0);
  float look = mirrorShape.y * (1.0 - into);
  vec2 rimAt = uCenter + local - dir * dist;
  vec2 across = vec2(-dir.y, dir.x) * mirrorShape.z * 0.7;
  bool mirrors = uMirror.x + uMirror.y > 0.0 && into < 1.0;
  float inside = min(uHalf.x, uHalf.y);
  vec3 seen = vec3(0.0);
  vec3 under = mirrors ? vec3(0.0) : uSurface;
  for (int i = 0; i < 3; i++) {
    float ahead = look * (0.4 + 0.3 * float(i));
    vec2 at = rimAt + dir * ahead;
    seen += (around(at, mirrorShape.z) * 0.4 + around(at + across, mirrorShape.z) * 0.3 + around(at - across, mirrorShape.z) * 0.3) * uSeen[i];
    if (mirrors) {
      vec2 below = rimAt - dir * min(ahead, inside);
      under += (around(below, mirrorShape.z) * 0.4 + around(below + across, mirrorShape.z) * 0.3 + around(below - across, mirrorShape.z) * 0.3) * uSeen[i];
    }
  }
  vec3 lies = abs(under - uSurface);
  under = mix(uSurface, under, smoothstep(uUnder.x, uUnder.y, max(max(lies.r, lies.g), lies.b)));
  // The light is white where it lands; the far side and the bottom are lit by what bounces back
  // from the surroundings, and take their colour (white from anything dark or grey).
  float seenMax = max(max(seen.r, seen.g), seen.b);
  vec3 bounce = mix(vec3(1.0), seen / max(seenMax, 1e-3), smoothstep(0.08, 0.5, seenMax) * uBounce.y);
  vec3 rimCol = mix(vec3(1.0), bounce, down * 0.6);
  rimCol = mix(rimCol, bounce * uBounce.x, back * 0.85);
  glass += rimCol * (rimLine * rimDir * uRim + fresnel * front * uFresnel * step(0.001, uRim)) * lit;

  // Reflection: the rim mirrors what differs from what the glass lies on (the page's surface, or
  // the picture under it). A neighbour of another colour shows on the rim that faces it; a darker
  // one dims it a little. What lies under the glass itself shows through it and is mirrored
  // nowhere: the tint covers the glass to its edge.
  // (uMirror: on the line, in the band inside it, that band's depth, the dimming. uSeen.w: the gain.)
  // much: how far what is seen differs from what is under; hue: that difference at full strength.
  vec3 differs = (seen - under) * uSeen.w;
  float much = max(max(abs(differs.r), abs(differs.g)), abs(differs.b));
  vec3 hue = differs / max(much, 1e-4);
  much = min(much, 1.0);
  // On the rim it is the rim light's own line, no thicker; the band begins inside that line.
  float band = pow(1.0 - into, uFall) * uMirror.y * smoothstep(0.0, rimW * 1.8, -dist);
  float mirror = min(lit * max(rimLine * uMirror.x, band), 1.0) * much * mirrorShare;
  // What it lacks of the colour under the glass is taken out of the glass; then the glass is
  // lifted towards the neighbour's colour: dark glass mirrors it on any page.
  glass *= 1.0 - max(-hue, 0.0) * mirror * uMirror.w;
  glass += max(clamp(under + hue, 0.0, 1.0) - glass, 0.0) * mirror;

  // Glow: light let in at one point, fading smoothly with distance. It brightens whatever glass
  // is near, evenly from the middle to the rim, a melted blob included (the halo is above),
  // unless the light is kept to the body (uGlowBlob: how much of it the blob takes).
  // Melted, the light of a press on a neighbour runs on into this side of the bridge.
  float glassL = max(dot(glass, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
  float glowHere = glowAt * mix(uGlowBlob, 1.0, lit);
  if (uNearCount > 0.0) glowHere = glowHere * ownLight + glowNear;
  glass *= pow(glassL, 1.0 / (1.0 + glowHere)) / glassL;

  // Pointer light (LIGHT): white laid over the glass, strongest where the press landed and falling
  // off evenly to nothing at its radius. (uLight: its centre, its radius, how white.)
  float white = uLight.w > 0.0 ? uLight.w * max(1.0 - length(local - uLight.xy) / max(uLight.z, 1e-3), 0.0) : 0.0;
  if (uNearCount > 0.0) white = white * ownLight + lightNear;
  if (white > 0.0) glass = mix(glass, vec3(1.0), min(white, 1.0));

  // Caustic: warm light gathering inside the bottom edge.
  glass += vec3(1.0, 0.92, 0.86) * smoothstep(0.72, 0.98, depth) * down * uCaustic * lit;

  // Bordered body (outline buttons): a flat line just inside the edge.
  glass = mix(glass, lineColor, smoothstep(-lineWidth - aa, -lineWidth + aa, dist) * lineAlpha);
  // An outline on the very edge, over that line: what is left of the line shows just inside it.
  if (uOutlineWidth > 0.0) glass = mix(glass, uOutline.rgb, smoothstep(-uOutlineWidth - aa, -uOutlineWidth + aa, dist) * uOutline.a);
  // The light on a bezel's rim (Glisse's, as iOS draws it): a line brightest at the very edge
  // and gone 1.22px in, slightly bowed. A light from the upper left lights the left side and the
  // top, its echo the right side and the bottom; it fades out over the corners between and is a
  // little wider on the two it faces.
  if (uBezelShine > 0.0) {
    float toLight = abs(dir.x + dir.y);
    float along = max(-dist, 0.0) / (1.22 * uCssPx * sqrt(max(1.0, toLight)));
    if (along < 1.0) glass = mix(glass, vec3(1.0), uBezelShine * pow(min(1.0, toLight), 1.5) * (1.0 - pow(along, 1.5)));
  }
  // ...and the line of a blob with its own glass, in its own shade.
  glass = mix(glass, vec3(uBlobLine.w), smoothstep(-uBlobLine.x - aa, -uBlobLine.x + aa, dist) * uBlobLine.y * own);
  vec4 col = mix(outsideCol, vec4(clamp(glass, 0.0, 1.0), 1.0), mask * cover);
  // Front layer (selected labels) sits on the frosted pill and fades as the lens clears.
  vec4 fg = texture(uFront, gl_FragCoord.xy / uSize) * mask * cover * uFrost * step(0.5, uTextured);
  outColor = fg + col * (1.0 - fg.a);
}
`;function Nr(){let t=document.createElement("canvas"),e=t.getContext("webgl2",{alpha:!0,premultipliedAlpha:!0,antialias:!1,depth:!1,stencil:!1});if(!e)return null;let a=(n,o)=>{let p=e.createShader(n);return p?(e.shaderSource(p,o),e.compileShader(p),p):null},i=a(e.VERTEX_SHADER,zr),r=a(e.FRAGMENT_SHADER,Or),s=e.createProgram();if(!i||!r||!s)return null;if(e.attachShader(s,i),e.attachShader(s,r),e.linkProgram(s),!e.getProgramParameter(s,e.LINK_STATUS)){for(let n of[i,r])e.getShaderParameter(n,e.COMPILE_STATUS)||console.warn("[liquid-glass] shader failed to compile",e.getShaderInfoLog(n));return null}e.useProgram(s),e.bindBuffer(e.ARRAY_BUFFER,e.createBuffer()),e.bufferData(e.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),e.STATIC_DRAW);let d=e.getAttribLocation(s,"a");e.enableVertexAttribArray(d),e.vertexAttribPointer(d,2,e.FLOAT,!1,0,0);let l=()=>{let n=document.createElement("canvas");return{canvas:n,ctx:n.getContext("2d")}},c=n=>{e.texParameteri(e.TEXTURE_2D,e.TEXTURE_WRAP_S,e.CLAMP_TO_EDGE),e.texParameteri(e.TEXTURE_2D,e.TEXTURE_WRAP_T,e.CLAMP_TO_EDGE),e.texParameteri(e.TEXTURE_2D,e.TEXTURE_MAG_FILTER,e.LINEAR),e.texParameteri(e.TEXTURE_2D,e.TEXTURE_MIN_FILTER,n?e.LINEAR_MIPMAP_LINEAR:e.LINEAR)},h=n=>{let o=e.createTexture();return e.bindTexture(e.TEXTURE_2D,o),e.texImage2D(e.TEXTURE_2D,0,e.RGBA,1,1,0,e.RGBA,e.UNSIGNED_BYTE,new Uint8Array(4)),c(n),n&&e.generateMipmap(e.TEXTURE_2D),o},w=l(),m=(n,o,p,b)=>n.tex&&n.w===o&&n.h===p?(e.bindTexture(e.TEXTURE_2D,n.tex),!1):(n.tex&&e.deleteTexture(n.tex),n.tex=e.createTexture(),e.bindTexture(e.TEXTURE_2D,n.tex),c(b),e.texStorage2D(e.TEXTURE_2D,b?Math.floor(Math.log2(Math.max(o,p)))+1:1,e.RGBA8,o,p),n.w=o,n.h=p,!0),v=(n,o,p,b)=>{let M=o.width,x=o.height;if(m(n,M,x,p)&&(b=null),b&&w.ctx){let u=Math.min(M,Math.max(w.canvas.width,b.w)),L=Math.min(x,Math.max(w.canvas.height,b.h));(w.canvas.width!==u||w.canvas.height!==L)&&(w.canvas.width=u,w.canvas.height=L),b={x:Math.min(b.x,M-u),y:Math.min(b.y,x-L),w:u,h:L};let P=w.ctx;P.globalCompositeOperation="copy",P.imageSmoothingEnabled=!1,P.drawImage(o,b.x,b.y,b.w,b.h,0,0,b.w,b.h),e.texSubImage2D(e.TEXTURE_2D,0,b.x,x-b.y-b.h,e.RGBA,e.UNSIGNED_BYTE,w.canvas)}else b=null,e.texSubImage2D(e.TEXTURE_2D,0,0,0,e.RGBA,e.UNSIGNED_BYTE,o);return p&&e.generateMipmap(e.TEXTURE_2D),b??null},S=l(),A=l();if(!S.ctx||!A.ctx)return null;let W=12,G=new Map,C=0,_=(n,o)=>{let p=l();return p.canvas.width=n,p.canvas.height=o,p},g=(n,o,p,b)=>{let M=`${n}x${o}|${p}x${b}`,x=G.get(M);if(!x){if(G.size>=W){let u="",L=1/0;for(let[X,ie]of G)ie.used<L&&([u,L]=[X,ie.used]);let P=G.get(u);for(let X of P?[P.back,P.front]:[])X&&(X.canvas.width=X.canvas.height=0);G.delete(u)}G.set(M,x={back:_(n,o),front:null,used:0})}return p&&!x.front&&(x.front=_(p,b)),x.used=++C,x},f={most:2},T=(n,o)=>{let p=n.refraction;if(!p||n.blob?.material||F(p.blurMix??1)<1)return 0;let b=Math.max(0,p.blur??0)*Math.min(1,Math.max(.05,n.tune?.frostEdge??1))*o;return b>0?F(Math.floor(Math.log2(b*.8)-.5),0,f.most):0},k=new Map,I=l();if(!I.ctx)return null;let D=[],V=new Map,j=.5,se=new Set,Y=.25,ae=2,me=document.createElement("canvas"),Z=me.getContext("2d",{willReadFrequently:!0}),q=n=>{if(!Z)return null;let o=Math.max(1,Math.round(n.width*Y)),p=Math.max(1,Math.round(n.height*Y));return(me.width<o||me.height<p)&&(me.width=Math.max(me.width,o),me.height=Math.max(me.height,p)),Z.globalCompositeOperation="copy",Z.imageSmoothingQuality="high",Z.drawImage(n,0,0,n.width,n.height,0,0,o,p),Z.getImageData(0,0,o,p).data},J=(n,o)=>{if(n.length!==o.length)return!0;for(let p=0;p<n.length;p++)if(Math.abs(n[p]-o[p])>ae)return!0;return!1},te,ee=()=>{if(te!==void 0)return te;te=null;let n=a(e.FRAGMENT_SHADER,Ur),o=e.createProgram(),p=e.createFramebuffer();return!n||!o||!p||(e.attachShader(o,i),e.attachShader(o,n),e.bindAttribLocation(o,d,"a"),e.linkProgram(o),!e.getProgramParameter(o,e.LINK_STATUS))?null:(e.useProgram(o),e.uniform1i(e.getUniformLocation(o,"uWas"),4),e.uniform1i(e.getUniformLocation(o,"uNext"),5),e.useProgram(s),te={program:o,at:e.getUniformLocation(o,"uMix"),fbo:p,sure:!1})},N=n=>{[n.pic,n.next]=[n.next,n.pic],n.since=0},ve=(n,o,p,b)=>{let M=ee();if(!M)return N(n);if(e.activeTexture(e.TEXTURE4),e.bindTexture(e.TEXTURE_2D,n.was.tex),e.activeTexture(e.TEXTURE5),e.bindTexture(e.TEXTURE_2D,n.next.tex),e.activeTexture(e.TEXTURE2),m(n.pic,n.w,n.h,!0),e.bindFramebuffer(e.FRAMEBUFFER,M.fbo),e.framebufferTexture2D(e.FRAMEBUFFER,e.COLOR_ATTACHMENT0,e.TEXTURE_2D,n.pic.tex,0),!M.sure&&(M.sure=!0,e.checkFramebufferStatus(e.FRAMEBUFFER)!==e.FRAMEBUFFER_COMPLETE))return e.bindFramebuffer(e.FRAMEBUFFER,null),te=null,N(n);e.viewport(0,0,n.w,n.h),e.useProgram(M.program),e.uniform4f(M.at,n.dx,n.dy,o,0),e.drawArrays(e.TRIANGLES,0,3),e.bindFramebuffer(e.FRAMEBUFFER,null),e.useProgram(s),e.viewport(0,0,p,b),e.generateMipmap(e.TEXTURE_2D)},de=400,B=2e3,ye=!1,ke=!1,Le={back:h(!0),front:h(!1)};e.activeTexture(e.TEXTURE3),e.bindTexture(e.TEXTURE_2D,Le.front),e.activeTexture(e.TEXTURE0);let H=120,we={reach:48,after:600};e.pixelStorei(e.UNPACK_FLIP_Y_WEBGL,!0),e.pixelStorei(e.UNPACK_PREMULTIPLY_ALPHA_WEBGL,!0),e.uniform1i(e.getUniformLocation(s,"uBack"),0),e.uniform1i(e.getUniformLocation(s,"uFront"),1),e.uniform1i(e.getUniformLocation(s,"uAround"),2);let re={area:15e4,sigma:5,texel:2.5,most:3};e.uniform1i(e.getUniformLocation(s,"uFrostPic"),3);let $e=e.getUniformLocation(s,"uFrostPass"),Fe=0,U={tex:null,fbo:null,w:0,h:0,broken:!1},Ke=(n,o)=>{if(U.broken)return!1;if(U.tex&&U.w>=n&&U.h>=o)return!0;let p=Math.max(U.w,n),b=Math.max(U.h,o);return U.tex&&e.deleteTexture(U.tex),U.tex=e.createTexture(),e.activeTexture(e.TEXTURE3),e.bindTexture(e.TEXTURE_2D,U.tex),c(!1),e.texStorage2D(e.TEXTURE_2D,1,e.RGBA8,p,b),U.fbo??=e.createFramebuffer(),e.bindFramebuffer(e.FRAMEBUFFER,U.fbo),e.framebufferTexture2D(e.FRAMEBUFFER,e.COLOR_ATTACHMENT0,e.TEXTURE_2D,U.tex,0),U.broken=e.checkFramebufferStatus(e.FRAMEBUFFER)!==e.FRAMEBUFFER_COMPLETE,e.bindFramebuffer(e.FRAMEBUFFER,null),U.w=p,U.h=b,!U.broken},Se=new Map,je=n=>(Se.has(n)||Se.set(n,e.getUniformLocation(s,n)),Se.get(n)??null),Re=[],Ue=[],Xe=[],R=(n,o,p,b,M)=>{Ue.push(n),Xe.push(p===void 0?1:b===void 0?2:M===void 0?3:4),Re.push(o,p??0,b??0,M??0)},Mt=new Map,Ae=()=>{for(let n=0;n<Ue.length;n++){let o=n*4,p=Re[o],b=Re[o+1],M=Re[o+2],x=Re[o+3],u=Mt.get(Ue[n]);if(u&&u[0]===p&&u[1]===b&&u[2]===M&&u[3]===x)continue;u?[u[0],u[1],u[2],u[3]]=[p,b,M,x]:Mt.set(Ue[n],u=[p,b,M,x]);let L=je(Ue[n]);Xe[n]===1?e.uniform1f(L,p):Xe[n]===2?e.uniform2f(L,p,b):Xe[n]===3?e.uniform3f(L,p,b,M):e.uniform4f(L,p,b,M,x)}},tt=new WeakMap,Me=new Set,He=window.matchMedia("(prefers-reduced-motion: reduce)"),it=!1,st=document.createElement("canvas");st.width=st.height=1;let nt=st.getContext("2d",{willReadFrequently:!0}),at=/^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|black|white|transparent)$/i,qe=new Map,Ie=n=>{if(!nt)return[1,1,1,1];let o=at.test(n)&&!/currentcolor/i.test(n),p=o?qe.get(n):void 0;if(p)return[p[0],p[1],p[2],p[3]];let b=document.createElement("span");b.style.color=n,document.body.appendChild(b);let M=getComputedStyle(b).color;b.remove(),nt.clearRect(0,0,1,1),nt.fillStyle=M,nt.fillRect(0,0,1,1);let[x,u,L,P]=nt.getImageData(0,0,1,1).data;return o&&(qe.size>400&&qe.clear(),qe.set(n,[x/255,u/255,L/255,P/255])),[x/255,u/255,L/255,P/255]},be={x:0,y:0,active:!1,moved:!1,mix:0},xe={x:0,y:0,over:null,id:-1},Be=new Map,Pt=!1,Oe=n=>n.canvas.parentElement,Tt=n=>!!n.blob&&Math.abs(xe.x-(n.sx-n.bodyX+n.blob.x))<=n.blob.hx&&Math.abs(xe.y-(n.sy+n.blob.y))<=n.blob.hy,gt=(n,o)=>{if((Math.abs(xe.x-o.sx)>o.hx||Math.abs(xe.y-o.sy)>o.hy)&&!Tt(o))return!1;if(o.free)return!0;let p=Oe(n);return!!p&&xe.over instanceof Node&&p.contains(xe.over)&&!p.matches(':disabled, [data-disabled], [aria-disabled="true"]')},K=n=>{let o=Oe(n);for(let[p,b]of Be){let M=Oe(p);if(p!==n&&!b.free&&p.visible&&o&&M&&M!==o&&o.contains(M)&&gt(p,b))return!1}return!0},Ee=(n,o,p)=>{let b=Be.get(n);if(!b)return!1;let M=b.press||b.key,x=ct.on&&M?ct.press:0;if(p){let u=b.glow.x!==x;return b.glow.x=x,b.glow.v=0,u}return At(b.glow,x,M?{omega:2*Math.PI/Math.max(ct.rise,.01),zeta:F(1-ct.riseBounce,.05,1)}:{omega:2*Math.PI/Math.max(ct.fade,.01),zeta:1},o)},De=":is([role=option],[role=menuitem],[data-glass-item],[data-glass-pick])",z=new Map,le=(n,o=!1)=>{if(o)return{...le(n),...Gr};if(n<=0)return Mn;if(n>=1)return oa;let p={...Mn};for(let b of Object.keys(p))p[b]=yt(Mn[b],oa[b],n);return p},oe=(n,o,p,b,M,x=!1,u=!1)=>{let L=Oe(n);if(!L)return null;let P=z.get(n);P||z.set(n,P={glow:{x:0,v:0},spread:{x:0,v:0},x:0,y:0,hold:0,level:0,small:0,height:0,by:-1,key:!1,choice:!1,halo:!1,brief:!1});let X=L.getBoundingClientRect();P.glow.x<.08&&(P.spread.x=P.spread.v=0),P.x=o===void 0?0:F(o-(X.left+X.width/2),-X.width/2,X.width/2),P.y=p===void 0?0:F(p-(X.top+X.height/2),-X.height/2,X.height/2),P.choice=!!b,P.halo=x,P.brief=u,P.height=(b??M??L).offsetHeight,P.small=b?0:1-It(2,2.4,(M??L).offsetWidth/Math.max(P.height,1));let ie=le(P.small,P.brief);return P.level=Math.min(Math.max(P.glow.x,0)+(b?ie.select:1),ie.stack),P.hold=ie.hold,ze(),P},Q=(n,o,p)=>{let b=z.get(n);if(!b)return!1;if(p){let X=b.glow.x!==0;return b.glow.x=b.glow.v=b.spread.x=b.spread.v=b.hold=0,X}let M=b.by!==-1||b.key||b.hold>0,x=b.hold>0;b.hold=Math.max(0,b.hold-o);let u=le(b.small,b.brief),L=At(b.glow,M?b.level:0,{omega:M?u.riseSpeed:u.fadeSpeed,zeta:1},o),P=At(b.spread,M||b.glow.x>.004?1:0,{omega:u.spreadSpeed,zeta:1},o);return x||L||P&&b.glow.x>.004},ne=n=>{let o=z.get(n);if(!o||o.glow.x<=.004)return;let p=le(o.small,o.brief),b=Math.max(.5,n.grow??1),M=F(o.spread.x),x=o.choice?p.selectReach+p.selectSpread*M:p.reach+p.spread*M;return{x:o.x/b,y:o.y/b,r:o.height*x,amount:Math.max(0,o.glow.x)*p.amount,blob:1,halo:o.halo?{around:"body",amount:p.halo}:void 0}},ue=new Map,pe=n=>{let o=ue.get(n);return o||ue.set(n,o={x:{x:0,v:0},y:{x:0,v:0},by:null,driftX:0,driftY:0,own:null,moved:"",scaled:""}),o},Te=(n,o)=>{let p=n.getBoundingClientRect();return{x:p.left+p.width/2-o.x.x,y:p.top+p.height/2-o.y.x}},dt=(n,o)=>{o.by=null,n.held=!1},ft=(n,o,p)=>{let b=ue.get(n);if(!b&&n.grow===void 0)return!1;let M=Oe(n);if(!M)return!1;let x=b??pe(n);x.by&&(n.pull!==!0||!Ce.on)&&dt(n,x);let u=1,L=1,P=!1;if(p)x.x.x=x.x.v=x.y.x=x.y.v=x.driftX=x.driftY=0;else if(x.by||x.x.x!==0||x.y.x!==0||x.x.v!==0||x.y.v!==0||x.driftX!==0||x.driftY!==0){let Ve=Math.max(M.offsetWidth,1),Pe=Math.max(M.offsetHeight,1),Ze=Math.max(Ve,Pe),Je=Ze<=Ce.smallUntil,Qe=0,Ne=0,fe=x.by;if(fe){let Ye=Te(M,x),rn=Je?fe.nowX-fe.x-(Ye.x-fe.cx):fe.nowX-F(fe.nowX,Ye.x-Ve/2,Ye.x+Ve/2),on=Je?fe.nowY-fe.y-(Ye.y-fe.cy):fe.nowY-F(fe.nowY,Ye.y-Pe/2,Ye.y+Pe/2),vn=Je?Ce.smallReach+Ce.smallReachPerPx*Ze:Math.min(Ce.reachMax,Ce.reach+Ce.reachPerPx*Ze);Qe=za(rn,vn,Ce.resistance),Ne=za(on,vn,Ce.resistance),o>0&&(x.driftX+=((Ye.x-fe.lastX)/o-x.driftX)*Math.min(1,o*Ce.driftIn),x.driftY+=((Ye.y-fe.lastY)/o-x.driftY)*Math.min(1,o*Ce.driftIn)),fe.lastX=Ye.x,fe.lastY=Ye.y}else x.driftX=Math.abs(x.driftX)<1?0:x.driftX*Math.exp(-o*Ce.driftOut),x.driftY=Math.abs(x.driftY)<1?0:x.driftY*Math.exp(-o*Ce.driftOut);let kt=fe?{omega:2*Math.PI/(Ce.follow+Ce.followPerPx*fe.size),zeta:1}:{omega:2*Math.PI/Ce.release,zeta:1-Ce.releaseBounce},qt=At(x.x,Qe,kt,o),wn=At(x.y,Ne,kt,o),Gn=Je?Ce.smallStretchMax:Ce.stretchMax,mt=(Ye,rn,on)=>Math.min(Gn,Ce.stretch*Math.abs(Ye.x)/rn+Ce.stretchPerSpeed*Math.abs(Ye.v)+Ce.stretchPerDrift*Math.abs(on)),Gt=mt(x.x,Ve,x.driftX),xn=mt(x.y,Pe,x.driftY);u=(1+Gt)/Math.sqrt(1+xn),L=(1+xn)/Math.sqrt(1+Gt),P=!!fe||qt||wn||x.driftX!==0||x.driftY!==0}let X=Math.abs(x.x.x)>.01||Math.abs(x.y.x)>.01,ie=`${x.x.x.toFixed(3)}px`,ce=`${x.y.x.toFixed(3)}px`,y=X?x.own?`calc(${x.own[0]} + ${ie}) calc(${x.own[1]??"0px"} + ${ce})`:`${ie} ${ce}`:"",$=n.grow??1,he=Math.abs(u-1)<1e-4&&Math.abs(L-1)<1e-4,O=he?$===1?"":$.toFixed(4):`${($*u).toFixed(5)} ${($*L).toFixed(5)}`;(y!==x.moved||O!==x.scaled)&&(P=!0),y!==x.moved&&(M.style.translate=x.moved=y),O!==x.scaled&&(M.style.scale=x.scaled=O);let Ge=n.pulled??(n.pulled={x:0,y:0,sx:1,sy:1});return Ge.x=X?x.x.x:0,Ge.y=X?x.y.x:0,Ge.sx=he?1:u,Ge.sy=he?1:L,P},bt=n=>{let o=be.x-n.screenX,p=be.y-n.screenY,b=Math.hypot(o,p),M=n.cursorLight?be.mix:0;return{aim:M>0&&b>.5?Math.round(Math.atan2(p,o)*(360/Math.PI))*Math.PI/360:-Math.PI/2,mix:M}},Dt=(n,o)=>{let p=ct.on&&o.pointerLight!==!1?F(n.glow.x):0;if(p<=0)return null;let b=.2126*o.surface[0]+.7152*o.surface[1]+.0722*o.surface[2],M=n.onBlob&&n.blob?Math.max(n.blob.hx,n.blob.hy):Math.max(o.hx,o.hy),x=F(ct.size*2*M,ct.sizeMin,Math.max(ct.sizeMin,ct.sizeMax));return[n.x,n.y,x,p*F(yt(ct.strengthDark,ct.strength,It(.25,.6,b)))]},lt=4,Wt=Array.from({length:lt},(n,o)=>["uNear","uNearShape","uNearTint","uNearLine","uNearLook","uNearShade","uNearMirror","uNearGlow","uNearLight"].map(p=>`${p}[${o}]`)),Xt=Array.from({length:lt},(n,o)=>`uNearPair[${o}]`),St=Wt[0].length*4+2,nn=n=>n.refraction?n.strength*Math.max(0,n.tune?.mirror??1)*F((1-n.refraction.frost)/.4):0,jn=n=>{let o=n.reflection?F(n.reflection.height*ge.reach,ge.reachMin,Math.max(ge.reachMin,ge.reachMax)):0;return{deep:Math.max(.01,ge.depth)*Math.max(1,Math.min(n.hx,n.hy,o||1/0)),reach:nn(n)>0&&n.reflection?o:0,soft:Math.max(0,ge.soft)*o}},wt=new Map,Ht=new Set,an=!1,Tr=(n,o)=>{let p=Oe(n);if(!p||!o||o.width<2||o.height<2)return null;let b=o.scale&&o.scale>0?o.scale:1,M=Math.max(0,Math.min(o.radius,o.hx-.5,o.hy-.5)),x=o.refraction?(o.band??0)*o.unit:0;return{v:n,m:o,host:p,g:b,sx:o.screenX,sy:o.screenY,x:o.screenX+o.bodyX*b,y:o.screenY,hx:Math.max(o.hx,.5*o.unit)*b,hy:Math.max(o.hy,.5*o.unit)*b,r:M*b,fr:Math.min(Math.max(M,x),Math.max(0,Math.min(o.hx,o.hy)-.5))*b,rest:Sn*o.unit*b,du:o.unit*b}},ga=n=>Number.parseInt(getComputedStyle(n).zIndex)||0,kr=(n,o,p,b,M)=>{let x=1/n.du,u=o.m,L=u.refraction,P=u.border?Math.max(0,u.borderWidth??1):0,X=u.border??u.color;M.push((o.x-n.sx)*x,(o.y-n.sy)*x,o.hx*x,o.hy*x),M.push(o.r*x,o.fr*x,Math.max(p*x,.001),Math.max(u.bevel,2)*o.du*x),M.push(u.color[0],u.color[1],u.color[2],L?F(L.frost):0),M.push(X[0],X[1],X[2],P>0?F(u.borderAlpha??1):0),M.push((L?.refract??0)*o.du*x,L?1:0,P*o.g*x,bt(u).aim),M.push(u.shadow*u.strength,u.shadowSoftness*o.du*x,u.shadowOffset*o.du*x,o.du*x);let ie=jn(u),ce=nn(n.m);M.push(ie.deep*o.g*x,ie.reach*o.g*x,ie.soft*o.g*x,ce>0?nn(u)/ce:0);let y=u.glow??ne(o.v);y?M.push((o.sx+y.x*o.g-n.sx)*x,(o.sy+y.y*o.g-n.sy)*x,y.r*o.g*x,Math.max(0,y.amount)):M.push(0,0,1,0);let $=Be.get(o.v),he=$?Dt($,u):null;he?M.push((o.sx+he[0]*o.g-n.sx)*x,(o.sy+he[1]*o.g-n.sy)*x,he[2]*o.g*x,he[3]):M.push(0,0,1,0);let[O,Ge]=[ga(n.host),ga(o.host)];M.push((O!==Ge?Ge>O:n.host.compareDocumentPosition(o.host)&Node.DOCUMENT_POSITION_FOLLOWING)?1:0,b)},Lr=n=>{let o=[],p=new Set;for(let u of Me){if(u.button!==!0||!u.visible)continue;p.add(u);let L=n.get(u);L===void 0&&n.set(u,L=u.lens(!1));let P=Tr(u,L);P&&o.push(P)}Ht=p;let b=new Set,M=new Set,x=new Set;for(let u of o){let L=[];for(let y of o){if(y===u||u.host.contains(y.host)||y.host.contains(u.host))continue;let $=ia(Math.min(u.rest,y.rest));if($<=0)continue;let he=Math.max(Math.abs(y.x-u.x)-u.hx-y.hx,Math.abs(y.y-u.y)-u.hy-y.hy),O=$*(1-It(.5,1,he/$));O>.05&&L.push({b:y,gap:he,k:O,join:(1-It($/4,$/2,he))*F(Bt.light)})}L.sort((y,$)=>y.gap-$.gap);let P=[],X=[];for(let{b:y,k:$,join:he}of L.slice(0,lt))kr(u,y,$,he,P),X.push(y.host);let ie=wt.get(u.v);((ie?.length??0)!==P.length||P.some((y,$)=>y!==ie[$]))&&b.add(u.v),P.length?(wt.set(u.v,P),x.add(u.v)):wt.delete(u.v);let ce=u.v.near??[];(ce.length!==X.length||X.some(y=>!ce.includes(y)))&&(u.v.near=X.length?X:void 0,M.add(u.v))}for(let u of[...wt.keys()])x.has(u)||(wt.delete(u),b.add(u));return{changed:b,regrouped:M}},Zn={grain:32,most:.85},Cr=(n,o,p,b,M,x)=>{let u=o.refraction;if(!u?.part||x||(u.blur??0)>0||(u.radial??0)>0||u.bezel&&u.bezel.depth>0||u.magnify<=-1||o.blob||o.droplet&&o.droplet.r>0||o.droplets?.length||n.button===!0&&Bt.on&&wt.get(n)?.length)return null;let L=o.unit,P=u.magnify>=0?1:1/(1+u.magnify),X=Math.max(o.hx,L/2)+2,ie=Math.max(o.hy,L/2)+2,ce=Math.abs(u.refract)*(1+.35*Math.abs(u.dispersion))*L,y=Math.max(u.blurCenter,u.blurEdge)+Math.log2(Math.max(L*p/2.27,.001)),$=2**(Math.ceil(Math.max(y,0))+2)+4,he=(Ze,Je,Qe)=>{let Ne=Math.max(0,Math.floor(F(Ze*p,0,Qe)-$)),fe=Math.min(Qe,Math.ceil(F(Je*p,0,Qe)+$)),kt=Math.min(Qe,Math.ceil((fe-Ne)/Zn.grain)*Zn.grain);return[Math.max(0,Math.min(Ne,Qe-kt)),kt]},[O,Ge]=he(o.cx+Math.min(0,P*(o.bodyX-X))-ce,o.cx+Math.max(0,P*(o.bodyX+X))+ce,b),[Ve,Pe]=he(o.cy-P*ie-ce,o.cy+P*ie+ce,M);return Ge*Pe<Zn.most*b*M?{x:O,y:Ve,w:Ge,h:Pe}:null},Ar=(n,o)=>!n||!!o&&n.x<=o.x&&n.y<=o.y&&n.x+n.w>=o.x+o.w&&n.y+n.h>=o.y+o.h,gn={pad:3,most:.85},Pr=(n,o,p,b,M,x)=>{if(M||x||n.blob||n.droplet&&n.droplet.r>0||n.droplets?.length)return null;let u=n.unit,L=Math.max(n.hx/u,.5),P=Math.max(n.hy/u,.5),X=L,ie=P,ce=P;if(n.shadow*n.strength>0){let Ze=n.shadowSoftness,Je=n.shadowOffset;if(!(Ze>0)||!Number.isFinite(Je))return null;X=L+1.5*Ze,ie=P+Math.max(0,Ze-Je,1.5*Ze-1.6*Je),ce=P+Math.max(0,Ze+Je,1.5*Ze+1.6*Je)}let y=u*o,$=(n.cx+n.bodyX)/u,he=n.cy/u,O=Math.max(0,Math.floor(($-X)*y)-gn.pad),Ge=Math.min(p,Math.ceil(($+X)*y)+gn.pad),Ve=Math.max(0,Math.floor((he-ie)*y)-gn.pad),Pe=Math.min(b,Math.ceil((he+ce)*y)+gn.pad);return Ge>O&&Pe>Ve&&(Ge-O)*(Pe-Ve)<gn.most*p*b?{x:O,y:Ve,w:Ge-O,h:Pe-Ve}:null},Jn=(n,o,p,b,M=!1,x=!1)=>{let u=b!==void 0?b:n.lens(o),L=tt.get(n);if(L||tt.set(n,L={sent:[],box:""}),!u||u.width<2||u.height<2){n.ctx.clearRect(0,0,n.canvas.width,n.canvas.height),L.sent.length=0;return}let P=`${u.left}|${u.top}|${u.width}|${u.height}`;if(P!==L.box){L.box=P;let E=n.canvas.style;E.left=`${u.left}px`,E.top=`${u.top}px`,E.width=`${u.width}px`,E.height=`${u.height}px`}let X=Math.min(window.devicePixelRatio||1,2),ie=Math.max(2,Math.round(u.width*X)),ce=Math.max(2,Math.round(u.height*X));(n.canvas.width!==ie||n.canvas.height!==ce)&&(n.canvas.width=ie,n.canvas.height=ce,L.sent.length=0);let y=u.unit,$=u.refraction,he=!0,O,Ge,Ve=!!$&&$.paint.length>1,Pe=T(u,X),Ze=$?.part?Cr(n,u,X,ie,ce,Pe):null;if($){O=k.get(n),O||k.set(n,O={back:{tex:null,w:0,h:0},front:{tex:null,w:0,h:0},w:0,h:0,skip:0,at:0,held:null,near:-1/0});let E=performance.now(),ut=O.w===ie&&O.h===ce&&O.skip===Pe,rt=Ar(O.held,Ze);be.active&&Math.abs(be.x-u.screenX)<=u.width/2+we.reach&&Math.abs(be.y-u.screenY)<=u.height/2+we.reach&&(O.near=E);let xt=x&&E-O.near>we.after;if(he=!p&&ut&&rt&&(M||xt||E-O.at<H),!he){let Lt=Pe?Math.max(2,Math.ceil(ie/2**Pe)):ie,Ct=Pe?Math.max(2,Math.ceil(ce/2**Pe)):ce,We=g(Lt,Ct,Ve?ie:0,Ve?ce:0);We.back.ctx.setTransform(1,0,0,1,0,0),We.back.ctx.clearRect(0,0,Lt,Ct),Pe?We.back.ctx.setTransform(Lt/u.width,0,0,Ct/u.height,0,0):We.back.ctx.setTransform(X,0,0,X,0,0),Ve&&We.front&&(We.front.ctx.setTransform(1,0,0,1,0,0),We.front.ctx.clearRect(0,0,ie,ce),We.front.ctx.setTransform(X,0,0,X,0,0)),he=$.paint(We.back.ctx,(We.front??A).ctx)===!1&&ut&&rt,he||(Ge=We,O.w=ie,O.h=ce,O.skip=Pe,O.at=E)}}Re.length=Ue.length=Xe.length=0;let Je=$?F((1-$.frost)/.4):0,Qe=u.strength*Math.max(0,u.tune?.mirror??1)*Je,Ne=Qe>.001?u.reflection:void 0;if(o&&u.reflection&&!Ne){let E=V.get(n);E&&(E.due=!0)}let fe,kt=!1,qt,wn=-1;if(Ne){let E=V.get(n);E||(ge.fade>0&&ee(),V.set(n,E={pic:{tex:null,w:0,h:0},was:{tex:null,w:0,h:0},next:{tex:null,w:0,h:0},since:0,over:0,even:!1,dx:0,dy:0,glance:null,w:0,h:0,at:0,left:0,top:0,reach:0,due:!0,timer:0,busy:!1})),qt=E;let ut=E,rt=F(Ne.height*ge.reach,ge.reachMin,Math.max(ge.reachMin,ge.reachMax)),xt=Math.max(2,Math.ceil((u.width+2*rt)*j)),Lt=Math.max(2,Math.ceil((u.height+2*rt)*j)),Ct=performance.now();if((o||Ne.live&&p||E.w!==xt||E.h!==Lt||E.reach!==rt)&&(E.due=!0),!(E.due&&E.w&&n.around==="moving"&&!Ne.live)){if(E.due&&E.w&&ye&&!Ne.live&&Ct-E.at<B)E.busy=!0;else if(E.due&&E.w&&Ct-E.at<de)E.timer||(E.timer=window.setTimeout(()=>{ut.timer=0,V.get(n)===ut&&(n.repaint=!0,ze())},de-(Ct-E.at)));else if(E.due){E.due=!1,(I.canvas.width!==xt||I.canvas.height!==Lt)&&(I.canvas.width=xt,I.canvas.height=Lt);let We=I.ctx;We.setTransform(1,0,0,1,0,0),We.clearRect(0,0,xt,Lt),We.setTransform(j,0,0,j,rt*j,rt*j),Ne.paint(We,rt),fe=E,E.since&&Ct-E.since>=E.over&&N(E);let Da=Math.max(0,Ne.live?Math.min(ge.fade,de):ge.fade),Ga=E.pic.tex!==null&&E.w===xt&&E.h===Lt&&E.reach===rt,aa=Da>0?q(I.canvas):null;Ga&&aa&&E.glance&&J(aa,E.glance)&&ee()?(kt=!0,E.since=Ct,E.over=Da,E.even=!!Ne.live,E.dx=(u.left-E.left)*j/xt,E.dy=-(u.top-E.top)*j/Lt):Ga||(E.since=0),E.glance=aa,E.w=xt,E.h=Lt,E.at=Ct,E.left=u.left,E.top=u.top,E.reach=rt,D.push(E),he=!1}}if(E.since){he=!1;let We=(Ct-E.since)/E.over;wn=We>=1?1:E.even?We:.5-.5*Math.cos(Math.PI*We),We<1&&se.add(n)}R("uAroundBox",(E.left-u.left-E.reach)/y,(E.top-u.top-E.reach)/y,E.w/j/y,E.h/j/y),R("uAroundScale",j*y),R("uReach",rt/y)}else R("uAroundBox",0,0,1,1),R("uAroundScale",1),R("uReach",0);R("uTextured",$?1:0),R("uRefract",$?.refract??0),R("uMag",$?.magnify??0),R("uDisp",$?.dispersion??0),R("uBlurCenter",$?.blurCenter??0),R("uBlurEdge",$?.blurEdge??0),R("uBlurShift",Math.log2(Math.max(y*X/2.27,.001))),R("uFrost",$?.frost??0),R("uBackSkip",Pe),R("uFrostBlur",Math.max(0,$?.blur??0)/y),R("uFrostMix",F($?.blurMix??1));let Gn=Math.max(0,$?.radial??0);R("uRadial",Gn*window.innerWidth/y,Gn*window.innerHeight/y);let mt=$?.bezel&&$.bezel.depth>0?$.bezel:void 0;R("uBezel",mt?mt.depth/y:0,mt?mt.bend/y:0,mt?F(mt.zoom??1,.25,8):1,mt?Math.max(0,mt.split??0):0),R("uBezelShine",mt?F(mt.shine??0):0),R("uCssPx",1/y),R("uSize",ie,ce),R("uRoom",Math.max(0,u.room?.x??0)*X,Math.max(0,u.room?.top??0)*X),R("uUnit",y*X),R("uDevicePx",1/(y*X)),R("uCenter",u.cx/y,u.cy/y),R("uHalf",Math.max(u.hx/y,.5),Math.max(u.hy/y,.5));let Gt=Math.max(0,Math.min(u.radius,u.hx-.5,u.hy-.5)/y);R("uRadius",Gt);let xn=$?mt?mt.depth/y:u.band??0:0;R("uBand",xn);let Ye=E=>Math.min(Math.max(E,xn),Math.max(0,(Math.min(u.hx,u.hy)-.5)/y));R("uFieldRadius",Ye(Gt));let[rn,on,vn,ka]=u.corners?u.corners.map(E=>Math.max(0,Math.min(E,u.hx-.5,u.hy-.5)/y)):[Gt,Gt,Gt,Gt];R("uCorners",rn,on,vn,ka),R("uFieldCorners",Ye(rn),Ye(on),Ye(vn),Ye(ka)),R("uBodyX",u.bodyX/y),R("uDrop",(u.droplet?.x??0)/y,(u.droplet?.r??0)/y,(u.droplet?.k??0)/y);let sn=u.droplets,La=sn?Math.min(Ua.length,sn.length):0;R("uDropCount",La);for(let E=0;E<La;E++)R(Ua[E],sn[E].x/y,sn[E].y/y,sn[E].r/y,sn[E].k/y);let et=u.blob;R("uBlob",(et?.x??0)/y,(et?.y??0)/y,(et?.hx??0)/y,(et?.hy??0)/y),R("uBlobShape",(et?.r??0)/y,(et?.k??0)/y),R("uBlobNeck",(et?.neck?.x??0)/y,(et?.neck?.w??0)/y),R("uBlobFade",et?.fade?.amount??0,et?.fade?.reach??.5);let Ft=et?.material;R("uBlobMat",F(Ft?.frost??0),Math.max(0,Ft?.blur??0)/y,Math.max(.05,Ft?.bendCurve??1.6),.35*Math.max(.05,Ft?.bendDepth??1)),R("uBlobLine",Math.max(0,Ft?.borderWidth??0)/y,F(Ft?.borderAlpha??0),Ft?1:0,F(Ft?.borderShade??1));let ea=Ft?.color??u.color;R("uBlobLook",ea[0],ea[1],ea[2],Math.max(0,Ft?.saturation??u.tune?.saturation??1)),R("uBevel",Math.max(u.bevel,2));let Rt=u.tune??{};R("uRim",.55*u.strength*(Rt.rim??1)),R("uCaustic",.08*u.strength*(Rt.caustic??1)),R("uInner",.1*u.strength*(Rt.inner??1)),R("uTopRefl",.3*u.strength*(Rt.reflection??1)),R("uTopBase",.02*u.strength*(Rt.reflection??1)),R("uRimWidth",Math.max(.05,Rt.rimWidth??1)),R("uFresnel",.02*(Rt.fresnel??1));let Ca=u.reflection?F(u.reflection.height*ge.reach,ge.reachMin,Math.max(ge.reachMin,ge.reachMax)):0,Br=Math.max(.01,ge.depth)*Math.max(1,Math.min(u.hx,u.hy,Ca||1/0))/y;R("uMirror",F(ge.line)*Qe,ge.band*Qe,Br,F(ge.dim)),R("uSoft",Math.max(0,ge.soft)*Ca/y);let ta=Math.max(ge.near+ge.mid+ge.far,.001);R("uSeen",ge.near/ta,ge.mid/ta,ge.far/ta,Math.max(0,ge.gain)),R("uBounce",Math.max(0,ge.bounce),F(ge.tint)*Je),R("uFall",Math.max(.05,ge.fall)),R("uUnder",Math.max(0,ge.under),Math.max(ge.under+.001,ge.underFull)),R("uBendCurve",Math.max(.05,Rt.bendCurve??1.6)),R("uEdgeBand",.35*Math.max(.05,Rt.bendDepth??1)),R("uSaturation",Math.max(0,Rt.saturation??1)),R("uFrostEdge",Math.max(.05,Rt.frostEdge??1)),R("uShadow",u.shadow*u.strength),R("uShadowSoft",u.shadowSoftness),R("uShadowOffset",u.shadowOffset),R("uShadowFlush",u.shadowFlush?1:0),R("uSurface",...u.surface),R("uColor",...u.color),R("uEdgeClear",u.edgeClear),R("uBorder",...u.border??u.color);let na=u.outline&&u.outline.alpha>0?Math.max(0,u.outline.width):0;R("uBorderWidth",u.border?(Math.max(0,u.borderWidth??1)+na)/y:0),R("uOutline",...u.outline?.color??u.color,na?F(u.outline.alpha):0),R("uOutlineWidth",na/y),R("uBorderAlpha",F(u.borderAlpha??1));let{aim:Aa,mix:Dr}=bt(u);R("uLightDir",Math.cos(Aa),Math.sin(Aa)),R("uLightMix",Dr);let _t=u.glow??ne(n);R("uGlow",(_t?.x??0)/y,(_t?.y??0)/y,(_t?.r??0)/y,Math.max(0,_t?.amount??0)),R("uGlowHalo",_t?.halo?_t.halo.around==="blob"&&et?2:1:0,F(_t?.halo?.amount??0)),R("uGlowBlob",F(_t?.blob??1));let _e=Be.get(n),$t=u.lightOf&&u.lightOf!==n?Be.get(u.lightOf):void 0;if($t)_e={...$t,x:$t.x+$t.sx-$t.bodyX-u.screenX,y:$t.y+$t.sy-u.screenY};else if(ct.on&&u.pointerLight!==!1){if(!_e){let ut=Oe(n);_e={glow:{x:0,v:0},x:0,y:0,press:!1,key:!1,free:!!ut&&getComputedStyle(ut).pointerEvents==="none",sx:0,sy:0,hx:0,hy:0,bodyX:0,blob:null,onBlob:!1},Be.set(n,_e)}_e.sx=u.screenX+u.bodyX,_e.sy=u.screenY,_e.hx=u.hx,_e.hy=u.hy,_e.bodyX=u.bodyX,_e.blob=et?{x:et.x,y:et.y,hx:et.hx,hy:et.hy}:null;let E=_e.press||xe.id!==-1&&gt(n,_e)&&K(n);E!==_e.press&&(Pt=!0,E&&(_e.x=xe.x-u.screenX,_e.y=xe.y-u.screenY,_e.onBlob=Tt(_e)&&(Math.abs(xe.x-_e.sx)>_e.hx||Math.abs(xe.y-_e.sy)>_e.hy))),_e.press=E}let yn=_e?Dt(_e,u):null;yn?R("uLight",yn[0]/y,yn[1]/y,yn[2]/y,yn[3]):R("uLight",0,0,1,0);let Nt=n.button===!0&&Bt.on?wt.get(n):void 0,_n=Nt?Math.min(lt,Nt.length/St):0;R("uNearCount",_n),_n&&R("uNearFade",Math.max(.01,Bt.lightFade));for(let E=0;E<_n;E++){let ut=Wt[E];for(let rt=0;rt<ut.length;rt++){let xt=E*St+rt*4;R(ut[rt],Nt[xt],Nt[xt+1],Nt[xt+2],Nt[xt+3])}R(Xt[E],Nt[E*St+St-2],Nt[E*St+St-1])}if(he&&L.sent.length===Re.length&&Re.every((E,ut)=>E===L.sent[ut]))return;L.sent=Re.slice(),(t.width<ie||t.height<ce)&&(t.width=Math.max(t.width,ie),t.height=Math.max(t.height,ce)),e.viewport(0,0,ie,ce),e.activeTexture(e.TEXTURE0),O&&Ge?O.held=v(O.back,Ge.back.canvas,!0,Ze):e.bindTexture(e.TEXTURE_2D,O?.back.tex??Le.back),e.activeTexture(e.TEXTURE1),O&&Ge?.front&&Ve?v(O.front,Ge.front.canvas,!1):e.bindTexture(e.TEXTURE_2D,Ve&&O?.front.tex||Le.front),fe&&kt?([fe.pic,fe.was]=[fe.was,fe.pic],e.activeTexture(e.TEXTURE5),v(fe.next,I.canvas,!0)):fe&&(e.activeTexture(fe.since?e.TEXTURE5:e.TEXTURE2),v(fe.since?fe.next:fe.pic,I.canvas,!0)),qt?.since&&(wn>=1?N(qt):ve(qt,wn,ie,ce)),e.activeTexture(e.TEXTURE2),e.bindTexture(e.TEXTURE_2D,qt?.pic.tex||Le.back),Ae();let Pa=$&&!et?.material?Math.max(0,$.blur??0)*Math.min(1,Math.max(.05,Rt.frostEdge??1))*X:0,zt=Pa>=re.sigma&&4*u.hx*u.hy*X*X>=re.area?Math.min(re.most,Math.floor(Pa/re.texel)):0,Fa=zt>=2?Math.ceil(ie/zt)+1:0,Ba=zt>=2?Math.ceil(ce/zt)+1:0;if(zt>=2&&Ke(Fa,Ba)){let E=1/(zt*U.w),ut=1/(zt*U.h);e.activeTexture(e.TEXTURE3),e.bindTexture(e.TEXTURE_2D,Le.front),e.bindFramebuffer(e.FRAMEBUFFER,U.fbo),e.invalidateFramebuffer(e.FRAMEBUFFER,[e.COLOR_ATTACHMENT0]),e.viewport(0,0,Fa,Ba),e.uniform4f($e,1,zt,E,ut),e.drawArrays(e.TRIANGLES,0,3),e.bindFramebuffer(e.FRAMEBUFFER,null),e.viewport(0,0,ie,ce),e.bindTexture(e.TEXTURE_2D,U.tex),e.uniform4f($e,2,zt,E,ut),Fe=2}else Fe&&(e.uniform4f($e,0,1,0,0),Fe=0);let pt=Pr(u,X,ie,ce,_n,!!_t?.halo);pt&&(e.enable(e.SCISSOR_TEST),e.scissor(pt.x,ce-pt.y-pt.h,pt.w,pt.h)),e.drawArrays(e.TRIANGLES,0,3),n.ctx.clearRect(0,0,ie,ce),pt?(e.disable(e.SCISSOR_TEST),n.ctx.drawImage(t,pt.x,t.height-ce+pt.y,pt.w,pt.h,pt.x,pt.y,pt.w,pt.h)):n.ctx.drawImage(t,0,t.height-ce,ie,ce,0,0,ie,ce),n.drawn?.()},bn=new Set,ba=n=>{let o=!1;for(let p of[...bn])p(n)?o=!0:bn.delete(p);return o},An=!1,Pn=0,wa=n=>{let o=Pn?Math.min((n-Pn)/1e3,.03333333333333333):.016666666666666666;Pn=n,An=ba(o),An?requestAnimationFrame(wa):Pn=0},xa=()=>{An||!bn.size||(An=!0,requestAnimationFrame(wa))},Fn=0,Bn=0,Fr=n=>{if(Fn=0,it)return;let o=Bn?Math.min((n-Bn)/1e3,1/30):1/60;Bn=n;let p=He.matches,b=be.active&&!p?1:0,M=be.mix;be.mix+=(b-be.mix)*Math.min(1,o*6),Math.abs(be.mix-b)<.002&&(be.mix=b);let x=be.moved||be.mix!==M;be.moved=!1;let u=be.mix!==b;ye=ke||u,ba(o)&&(u=ye=!0);let L=Bt.on;if(!L&&wt.size){for(let y of wt.keys())y.near=void 0,y.dirty=!0;wt.clear()}let P=[],X=!1,ie=!1,ce=an;an=!1;for(let y of Me){let $=y.step(o,p),he=ft(y,o,p),O=$||he,Ge=Ee(y,o,p),Ve=Q(y,o,p),Pe=Ge||Ve;(O||Pe)&&(u=ye=!0);let Ze=L&&y.button===!0;Ze&&y.visible!==Ht.has(y)&&(ce=!0);let Je=se.delete(y);if(!y.visible)continue;let Qe=y.repaint===!0;if(y.around==="changed"){let Ne=V.get(y);Ne&&X?ie=!0:(y.around=void 0,Ne&&(X=Je=Ne.due=!0))}if(O||Pe||y.dirty||Qe||x||Je){let Ne=!(O||Pe||y.dirty||Qe||x),fe=y.dirty;y.dirty=!1,y.repaint=!1;let kt=!(O||Pe||fe||Qe);Ze?P.push({v:y,refresh:fe,repaint:O||fe||Qe,kept:Ne,lightOnly:kt}):Jn(y,fe,O||fe||Qe,void 0,Ne,kt)}}if(L&&(P.length||ce)){let y=new Map;for(let O of P)y.set(O.v,O.v.lens(O.refresh));let{changed:$,regrouped:he}=Lr(y);for(let O of P)Jn(O.v,O.refresh,O.repaint||he.has(O.v),y.get(O.v),O.kept,O.lightOnly&&!$.has(O.v)&&!he.has(O.v));for(let O of $)O.visible&&!P.some(Ge=>Ge.v===O)&&Jn(O,!1,he.has(O),y.get(O))}if(Pt&&(u=!0),Pt=!1,u)for(let y of D)y.busy=!0;if(D.length=0,ke=u,u)ze();else{Fn||(Bn=0);let y=!1;for(let[$,he]of V)he.busy&&(he.busy=!1,he.due=!0,he.at=0,$.repaint=!0,y=!0);y&&ze()}(se.size||ie)&&ze()},ze=()=>{!Fn&&!it&&(Fn=requestAnimationFrame(Fr))},Dn=()=>{for(let n of Me)n.dirty=!0;ze()},va=120,vt={at:0,timer:0,boxes:new Set,beside:new Set},ya=()=>{let n=va-(performance.now()-vt.at);if(n>1){vt.timer=window.setTimeout(ya,n);return}vt.timer=0,vt.boxes.clear();let o=!1;for(let p of vt.beside)Me.has(p)&&(p.around="changed",o=!0);vt.beside.clear(),o&&ze()};window.addEventListener("scroll",n=>{let o=n.target instanceof Element?n.target:null;if(!(!o||!V.size)){if(!vt.boxes.has(o)){vt.boxes.add(o);let p;for(let[b,M]of V){if(!b.visible||!M.w||vt.beside.has(b)||o.contains(b.canvas))continue;p??=o.getBoundingClientRect();let x=b.canvas.getBoundingClientRect();p.right>x.left-M.reach&&p.left<x.right+M.reach&&p.bottom>x.top-M.reach&&p.top<x.bottom+M.reach&&(vt.beside.add(b),b.around="moving")}}vt.at=n.timeStamp,vt.timer||(vt.timer=window.setTimeout(ya,va))}},{passive:!0,capture:!0}),window.addEventListener("pointermove",n=>{n.pointerType==="mouse"&&(be.x=n.clientX,be.y=n.clientY,be.active=!0,be.moved=!0,ze())},{passive:!0}),document.documentElement.addEventListener("pointerleave",()=>{be.active=!1,be.moved=!0,ze()}),window.addEventListener("pointerdown",n=>{if(!Ce.on||n.button!==0||He.matches||!(n.target instanceof Node)||ra.has(n))return;let o=null,p=null;for(let x of Me){let u=Oe(x);if(!(x.pull!==!0||!u||!u.contains(n.target)||u.matches(':disabled, [data-disabled], [aria-disabled="true"]'))){if(ue.get(x)?.by)return;(!p||p.contains(u))&&(o=x,p=u)}}if(!o||!p)return;let b=pe(o);if(!b.moved){let x=getComputedStyle(p).translate;b.own=!x||x==="none"?null:x.split(" ")}let M=Te(p,b);b.by={id:n.pointerId,x:n.clientX,y:n.clientY,nowX:n.clientX,nowY:n.clientY,cx:M.x,cy:M.y,lastX:M.x,lastY:M.y,size:Math.max(p.offsetWidth,p.offsetHeight)},b.driftX=b.driftY=0,o.held=!0,ze()},{passive:!0,capture:!0}),window.addEventListener("pointermove",n=>{for(let o of ue.values())o.by?.id===n.pointerId&&(o.by.nowX=n.clientX,o.by.nowY=n.clientY,ze())},{passive:!0,capture:!0});let Ma=n=>{for(let[o,p]of ue)p.by?.id===n.pointerId&&(dt(o,p),ze())};window.addEventListener("pointerup",Ma,{passive:!0,capture:!0}),window.addEventListener("pointercancel",Ma,{passive:!0,capture:!0});let Qn=()=>{be.moved=!0,ze()};window.addEventListener("pointermove",n=>{!ct.on||n.pointerId!==xe.id||(xe.x=n.clientX,xe.y=n.clientY,xe.over=n.target,Qn())},{passive:!0,capture:!0}),window.addEventListener("pointerdown",n=>{!ct.on||n.button!==0||ra.has(n)||(xe.x=n.clientX,xe.y=n.clientY,xe.over=n.target,xe.id=n.pointerId,Qn())},{passive:!0,capture:!0});let Sa=n=>{if(n.pointerId===xe.id){xe.id=-1;for(let o of Be.values())o.press=!1;Qn()}};window.addEventListener("pointerup",Sa,{passive:!0,capture:!0}),window.addEventListener("pointercancel",Sa,{passive:!0,capture:!0}),window.addEventListener("pointerdown",n=>{if(n.button!==0||ra.has(n)||!(n.target instanceof Node))return;let o=n.target instanceof Element?n.target.closest(De):null,p=o&&!o.matches('[data-disabled], [aria-disabled="true"]')?o:null,b=null,M=null;for(let u of Me){let L=Oe(u);!L||L.matches(':disabled, [data-disabled], [aria-disabled="true"]')||(u.button===!0?!(u.pressArea??L).contains(n.target):!p||u.choices===!1||!u.visible||!L.contains(p))||(!M||M.contains(L))&&(b=u,M=L)}let x=b&&oe(b,n.clientX,n.clientY,b.button===!0?void 0:p??void 0);x&&(x.by=n.pointerId)},{passive:!0,capture:!0});let Ra=n=>{for(let o of z.values())o.by===n.pointerId&&(o.by=-1,ze())};window.addEventListener("pointerup",Ra,{passive:!0,capture:!0}),window.addEventListener("pointercancel",Ra,{passive:!0,capture:!0});let Ea=n=>{if(n.key!==" "&&n.key!=="Enter")return;let o=n.type==="keydown";if(o&&n.repeat)return;if(!o){for(let L of z.values())L.key=!1;return ze()}let p=document.activeElement;if(!p)return;let b=p.closest(De),M=b&&!b.matches('[data-disabled], [aria-disabled="true"]')?b:null,x=null,u=null;for(let L of Me){let P=Oe(L);if(!(!P||P.matches(':disabled, [data-disabled], [aria-disabled="true"]')))if(L.button===!0){if(!p.contains(L.canvas))continue;let X=oe(L);X&&(X.key=!0)}else M&&L.choices!==!1&&L.visible&&P.contains(M)&&(!u||u.contains(P))&&(x=L,u=P)}if(x&&M){let L=M.getBoundingClientRect(),P=oe(x,L.left+L.width/2,L.top+L.height/2,M);P&&(P.key=!0)}ze()};window.addEventListener("keydown",Ea,!0),window.addEventListener("keyup",Ea,!0),window.addEventListener("focusout",()=>{for(let n of z.values())n.key=!1;ze()},!0);let Ta=n=>{if(n.key!==" "&&n.key!=="Enter")return;let o=n.type==="keydown";if(o&&(!ct.on||n.repeat))return;let p=document.activeElement;for(let[b,M]of Be){let x=o&&!M.free&&!!p&&p.contains(b.canvas);x&&!M.key&&!M.press&&(M.x=M.bodyX,M.y=0),M.key=x}ze()};return window.addEventListener("keydown",Ta,!0),window.addEventListener("keyup",Ta,!0),window.addEventListener("focusout",()=>{for(let n of Be.values())n.key=!1;ze()},!0),new MutationObserver(Dn).observe(document.documentElement,{attributes:!0,attributeFilter:["class","data-theme","style"]}),new MutationObserver(Dn).observe(document.body,{attributes:!0,attributeFilter:["data-theme"],subtree:!0}),window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change",Dn),window.addEventListener("resize",Dn,{passive:!0}),t.addEventListener("webglcontextlost",()=>{it=!0;for(let n of Me)n.lost(),n.ctx.clearRect(0,0,n.canvas.width,n.canvas.height);for(let[n,o]of ue){let p=Oe(n);n.held=!1,p&&o.moved&&(p.style.translate=""),p&&o.scaled&&(p.style.scale="")}ue.clear(),xa(),zn=void 0}),{add:n=>{Me.add(n),an=!0,ze()},remove:n=>{Me.delete(n),Be.delete(n),z.delete(n),n.button===!0&&(an=!0,ze()),wt.delete(n),Ht.delete(n),n.near=void 0;let o=ue.get(n);if(o){ue.delete(n),n.held=!1;let M=Oe(n);M&&o.moved&&(M.style.translate=""),M&&o.scaled&&(M.style.scale="")}let p=V.get(n);p&&(V.delete(n),se.delete(n),clearTimeout(p.timer),e.deleteTexture(p.pic.tex),e.deleteTexture(p.was.tex),e.deleteTexture(p.next.tex));let b=k.get(n);b&&(k.delete(n),e.deleteTexture(b.back.tex),e.deleteTexture(b.front.tex))},wake:ze,light:(n,o)=>{n.button===!0||o?.press?oe(n,void 0,void 0,void 0,o?.on,o?.press===!0&&n.button!==!0,o?.brief):oe(n,void 0,void 0,o?.on??Oe(n)??void 0,void 0,!1,o?.brief)},lit:n=>(z.get(n)?.glow.x??0)>.004||(Be.get(n)?.glow.x??0)>.004,drive:n=>(bn.add(n),it?xa():ze(),()=>{bn.delete(n)}),resolveColor:Ie}}var zn;function jt(){return typeof window>"u"?null:(zn===void 0&&(zn=Nr()),zn)}var Ir=["TopLeft","TopRight","BottomRight","BottomLeft"];function Oa(t,e,a){let i=t.borderRadius;if(i&&!i.includes("%")&&!i.includes(" ")&&!i.includes("/"))return Math.min(parseFloat(i)||0,e/2,a/2);let r=t.borderTopLeftRadius;return!r.includes("%")&&!r.includes(" ")&&r===t.borderTopRightRadius&&r===t.borderBottomRightRadius&&r===t.borderBottomLeftRadius?Math.min(parseFloat(r)||0,e/2,a/2):Ir.map(s=>{let[d="0",l=d]=t[`border${s}Radius`].split(" ");return{x:Math.max(0,Zt(d,e)),y:Math.max(0,Zt(l,a))}})}var $a=t=>typeof t=="number"?t>0:t.some(e=>e.x>0&&e.y>0),Wr=(t,e)=>typeof t=="number"?Math.max(0,t-e):t.map(a=>({x:Math.max(0,a.x-e),y:Math.max(0,a.y-e)})),En=t=>!!t&&t!=="transparent"&&!/rgba\(.*,\s*0\)$/.test(t)&&!/\/\s*0\)$/.test(t);function Ot(t,e){let a=[],i=0,r=0;for(let s=0;s<t.length;s++){let d=t[s];d==="("?i++:d===")"?i--:d===e&&i===0&&(a.push(t.slice(r,s)),r=s+1)}return a.push(t.slice(r)),a.map(s=>s.trim()).filter(Boolean)}var Zt=(t,e)=>t.endsWith("%")?e*parseFloat(t)/100:parseFloat(t)||0;function ln(t,e){if(!t)return e/2;let a=/^calc\(([-\d.]+)% ([+-]) ([\d.]+)px\)$/.exec(t);return a?e*Number(a[1])/100+(a[2]==="-"?-1:1)*Number(a[3]):/^-?[\d.]/.test(t)?Zt(t,e):t==="left"||t==="top"?0:t==="right"||t==="bottom"?e:e/2}function ca(t,e,a){let[i,r,s,d]=Ot(t," ");return d?[i==="right"?e-ln(r,e):ln(r,e),s==="bottom"?a-ln(d,a):ln(d,a)]:((i==="top"||i==="bottom"||r==="left"||r==="right")&&([i,r]=[r,i]),[ln(i,e),ln(r,a)])}var Na=new WeakMap;function Rn(t,e=""){let a=Na.get(t);if(a&&a.key===e)return a.ok;let i=!1;try{let r=document.createElement("canvas");r.width=r.height=1;let s=r.getContext("2d",{willReadFrequently:!0});s&&(s.drawImage(t,0,0,1,1),s.getImageData(0,0,1,1),i=!0)}catch{}return Na.set(t,{key:e,ok:i}),i}var sa=new WeakMap;function Va(t,e){if(t.complete)return t.naturalWidth>0;if(!e)return!1;let a=sa.get(t);if(!a){let i=a=new Set;sa.set(t,i),t.addEventListener("load",()=>{sa.delete(t),i.forEach(r=>r())},{once:!0})}return a.add(e),!1}var Xr=t=>{try{let e=new URL(t,location.href);return e.protocol==="data:"||e.protocol==="blob:"||e.origin===location.origin}catch{return!1}},Un=new Map;function Ya(t){let e=Un.get(t);return e||(Un.size>200&&Un.clear(),e=new Image,Xr(t)||(e.crossOrigin="anonymous"),e.decoding="async",e.src=t,Un.set(t,e)),e}function Ia(t,e,a,i,r,s,d){let l=d.objectFit,c=r.w,h=r.h;if(l!=="fill"){let S=Math.min(r.w/a,r.h/i),A=l==="cover"?Math.max(r.w/a,r.h/i):l==="none"?1:l==="scale-down"?Math.min(1,S):S;c=a*A,h=i*A}let[w,m]=ca(d.objectPosition,r.w-c,r.h-h),v=$a(s)||c>r.w+.5||h>r.h+.5;v&&(t.save(),t.beginPath(),t.roundRect(r.x,r.y,r.w,r.h,s),t.clip()),t.drawImage(e,r.x+w,r.y+m,c,h),v&&t.restore()}function Wa(t,e){let a=[];for(let i of t){let r=Ot(i," "),s=[];for(;r.length&&/^-?[\d.]+(%|px)$/.test(r[r.length-1]);)s.unshift(r.pop());if(!r.length)continue;let d=r.join(" ").replace(/currentcolor/gi,e);s.length||a.push({color:d,at:null,px:!1});for(let l of s)a.push({color:d,at:parseFloat(l),px:l.endsWith("px")})}return a.length>1?a:null}function Ka(t,e){let a=/^url\((['"]?)(.*)\1\)$/.exec(t);if(a)return{kind:"url",src:a[2]};let i=/^(repeating-)?(linear|radial)-gradient\(([\s\S]*)\)$/.exec(t);if(!i)return null;let r=!!i[1],s=Ot(i[3],","),d=s[0]??"",l=d.replace(/\bin\s+[\w-]+(\s+\w+\s+hue)?/i,"").trim(),c=l===""&&d!=="";if(i[2]==="linear"){let A=Math.PI,W="",G=c;if(/^to\s/.test(l)){let _=/top/.test(l)?"t":/bottom/.test(l)?"b":"",g=/left/.test(l)?"l":/right/.test(l)?"r":"";_&&g?W=_+g:A={t:0,r:Math.PI/2,b:Math.PI,l:Math.PI*1.5}[_||g]??Math.PI,G=!0}else if(/^-?[\d.]+(deg|grad|rad|turn)$/.test(l)){let _=parseFloat(l);A=l.endsWith("turn")?_*Math.PI*2:l.endsWith("grad")?_*Math.PI/200:l.endsWith("rad")?_:_*Math.PI/180,G=!0}let C=Wa(G?s.slice(1):s,e);return C&&{kind:"linear",repeating:r,stops:C,angle:A,corner:W}}let h=c||/^(circle|ellipse|closest-|farthest-|at\s|-?[\d.]+(px|%))/.test(l),[w="",m="center"]=h?l.split(/\s*\bat\s+/):[],v=w.match(/-?[\d.]+(px|%)/g)??[],S=Wa(h?s.slice(1):s,e);return S&&{kind:"radial",repeating:r,stops:S,circle:/circle/.test(w)||v.length===1,extent:/(closest|farthest)-(side|corner)/.exec(w)?.[0]??"farthest-corner",size:v,at:m}}var On=new Map;function Hr(t){let e=t.backgroundImage,a=/currentcolor/i.test(e)?`${e}|${t.color}`:e,i=On.get(a);return i||(On.size>300&&On.clear(),i=Ot(e,",").map(r=>Ka(r,t.color)),On.set(a,i)),i}function Xa(t){let e=/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(t);if(e)return`rgba(${e[1]}, ${e[2]}, ${e[3]}, 0)`;let a=/^([a-z-]+\([^/)]+?)\s*(\/[^)]*)?\)$/.exec(t);return a?`${a[1]} / 0)`:t}function Ha(t,e,a,i=1){let r=t.map(w=>w.at===null?null:w.px?w.at/Math.max(e,1e-6):w.at/100);r[0]===null&&(r[0]=0),r[r.length-1]===null&&(r[r.length-1]=1);for(let w=1;w<r.length;w++){if(r[w]===null){let m=w;for(;r[m]===null;)m++;let v=r[w-1],S=Math.max(r[m],v);for(let A=w;A<m;A++)r[A]=v+(S-v)*(A-w+1)/(m-w+1)}r[w]=Math.max(r[w],r[w-1])}let s=[];t.forEach((w,m)=>{let v=r[m],S=t[m-1],A=t[m+1],W=!En(w.color),G=W&&!!S&&En(S.color),C=W&&!!A&&En(A.color);G&&s.push([v,Xa(S.color)]),C&&s.push([v,Xa(A.color)]),!G&&!C&&s.push([v,w.color])});let d=s[0][0],l=s[s.length-1][0],c=l-d;if(a&&c>1e-4){let w=Math.floor(-d/c),m=Math.ceil((i-d)/c)-w;if(m>200)return null;let v=s;s=[];for(let S=w;S<w+m;S++)for(let[A,W]of v)s.push([A+S*c,W]);d+=w*c,l=d+m*c}let h=Math.max(l-d,.02/Math.max(e,1e-6));return{from:d,to:d+h,stops:s.map(([w,m])=>[Math.min(1,Math.max(0,(w-d)/h)),m])}}function ja(t,e,a,i){if(e.kind==="linear"){let A=e.angle;if(e.corner){let k=Math.atan2(i,a);A={tr:k,br:Math.PI-k,bl:Math.PI+k,tl:-k}[e.corner]??k}let W=Math.sin(A),G=Math.cos(A),C=Math.abs(a*W)+Math.abs(i*G),_=Ha(e.stops,C,e.repeating);if(!_)return;let g=k=>a/2+W*C*(k-.5),f=k=>i/2-G*C*(k-.5),T=t.createLinearGradient(g(_.from),f(_.from),g(_.to),f(_.to));for(let[k,I]of _.stops)T.addColorStop(k,I);t.fillStyle=T,t.fillRect(0,0,a,i);return}let[r,s]=ca(e.at,a,i),d=[Math.abs(r),Math.abs(a-r)],l=[Math.abs(s),Math.abs(i-s)],c=e.extent.startsWith("closest")?Math.min:Math.max,h=c(...d),w=c(...l);if(e.size.length?(h=Zt(e.size[0],a),w=e.size[1]?Zt(e.size[1],i):h):e.circle?h=w=e.extent.endsWith("corner")?Math.hypot(h,w):c(h,w):e.extent.endsWith("corner")&&(h*=Math.SQRT2,w*=Math.SQRT2),h<.01||w<.01)return;let m=Ha(e.stops,h,e.repeating,Math.hypot(Math.max(...d)/h,Math.max(...l)/w));if(!m)return;let v=Math.max(0,h*m.from),S=t.createRadialGradient(0,0,v,0,0,Math.max(h*m.to,v+.001));for(let[A,W]of m.stops)S.addColorStop(A,W);t.save(),t.translate(r,s),t.scale(1,w/h),t.fillStyle=S,t.fillRect(-r,-s*h/w,a,i*h/w),t.restore()}function qr(t,e,a,i,r){let s=Hr(e),d=Ot(e.backgroundSize,","),l=Ot(e.backgroundPosition,","),c=Ot(e.backgroundRepeat,",");for(let h=s.length-1;h>=0;h--){let w=s[h];if(!w)continue;let m=null,v=a.w,S=a.h;if(w.kind==="url"){if(m=Ya(w.src),!Va(m,r)||!Rn(m))continue;v=m.naturalWidth,S=m.naturalHeight}let A=d[h%d.length]??"auto";if(A==="cover"||A==="contain"){let Y=(A==="cover"?Math.max:Math.min)(a.w/v,a.h/S);v*=Y,S*=Y}else{let[Y="auto",ae="auto"]=Ot(A," "),me=v/S;Y!=="auto"&&(v=Zt(Y,a.w)),ae!=="auto"&&(S=Zt(ae,a.h)),m&&Y!=="auto"&&ae==="auto"&&(S=v/me),m&&Y==="auto"&&ae!=="auto"&&(v=S*me)}if(!(v>=.5&&S>=.5))continue;let[W,G]=ca(l[h%l.length]??"0% 0%",a.w-v,a.h-S),C=c[h%c.length]??"repeat",[_,g=_]=C.split(" "),f=C!=="repeat-y"&&_!=="no-repeat",T=C!=="repeat-x"&&g!=="no-repeat",k=a.x+W,I=a.y+G,D=f?Math.floor((i.x-k)/v):0,V=f?Math.floor((i.x+i.w-k-.01)/v):0,j=T?Math.floor((i.y-I)/S):0,se=T?Math.floor((i.y+i.h-I-.01)/S):0;if(!((V-D+1)*(se-j+1)>400))try{for(let Y=j;Y<=se;Y++)for(let ae=D;ae<=V;ae++)t.save(),t.translate(k+ae*v,I+Y*S),m?t.drawImage(m,0,0,v,S):ja(t,w,v,S),t.restore()}catch{t.restore()}}}function $r(t,e,a,i,r,s,d,l){let c=e.textContent??"",h=c.replace(/\s+/g," ").trim();if(!h)return;l.selectNodeContents(e);let w=[...l.getClientRects()].filter(g=>g.width>.5);if(!w.some(d))return;let m=a.textTransform;m==="uppercase"?h=h.toLocaleUpperCase(s):m==="lowercase"?h=h.toLocaleLowerCase(s):m==="capitalize"&&(h=h.replace(/(^|\s)(\S)/g,(g,f,T)=>f+T.toUpperCase()));let v=a.direction==="rtl";t.font=`${a.fontStyle} ${a.fontWeight} ${a.fontSize} ${a.fontFamily}`,"letterSpacing"in t&&(t.letterSpacing=a.letterSpacing==="normal"?"0px":a.letterSpacing),t.direction=v?"rtl":"ltr",t.textAlign="left",t.fillStyle=a.color,t.textBaseline="alphabetic";let S=t.measureText("Hg\u0130\u015F"),A=S.fontBoundingBoxAscent,W=S.fontBoundingBoxDescent,G=t.measureText(" ").width,C=h.split(" "),_=0;w.forEach((g,f)=>{let T="";if(f===w.length-1)T=C.slice(_).join(" ");else for(;_<C.length;){let D=T?`${T} ${C[_]}`:C[_];if(T&&t.measureText(D).width>g.width+1)break;T=D,_++}if(!T||!d(g))return;let k=f===0&&!v&&/^\s/.test(c)&&g.width-t.measureText(T).width>G*.5?G:0,I=g.top-r+(g.height-(A+W))/2+A;t.fillText(T,g.left-i+k,I)})}var Ut;function Vr(t,e,a,i){let r=t.getTransform(),s=r.a,d=r.d,l=Math.max(0,Math.floor(e.x*s+r.e)),c=Math.max(0,Math.floor(e.y*d+r.f)),h=Math.min(t.canvas.width,Math.ceil((e.x+e.w)*s+r.e))-l,w=Math.min(t.canvas.height,Math.ceil((e.y+e.h)*d+r.f))-c;if(h<1||w<1)return;let m=Math.ceil(i*s*3);Ut??=document.createElement("canvas"),Ut.width=h+2*m,Ut.height=w+2*m;let v=Ut.getContext("2d");v&&(v.imageSmoothingEnabled=!1,v.drawImage(t.canvas,l,c,h,w,m,m,h,w),v.drawImage(Ut,m,m,1,w,0,m,m,w),v.drawImage(Ut,m+h-1,m,1,w,m+h,m,m,w),v.drawImage(Ut,0,m,h+2*m,1,0,0,h+2*m,m),v.drawImage(Ut,0,m+w-1,h+2*m,1,0,m+w,h+2*m,m),t.save(),t.beginPath(),t.roundRect(e.x,e.y,e.w,e.h,a),t.clip(),t.setTransform(1,0,0,1,0,0),t.globalAlpha=1,t.clearRect(l,c,h,w),t.filter=`blur(${i*s}px)`,t.drawImage(Ut,l-m,c-m),t.restore())}function Yr(t,e){let a=t.maskImage||t.webkitMaskImage;if(!a||a==="none"||!a.includes("gradient(")||Ot(a,",").length!==1)return null;let i=t.maskSize||"auto",r=t.maskPosition||"0% 0%";if(i!=="auto"&&i!=="auto auto"||!/^(0%|0px) (0%|0px)$/.test(r))return null;let d=/gradient\(\s*(to\s+(left|right)\s*,|(90|270|-90)deg)/.test(a)?e.w:e.h,l=a.replace(/calc\(\s*(-?[\d.]+)%\s*([+-])\s*([\d.]+)px\s*\)/g,(h,w,m,v)=>`${d*Number(w)/100+(m==="-"?-1:1)*Number(v)}px`);if(l.includes("calc("))return null;let c=Ka(l,t.color);return c&&c.kind!=="url"?c:null}var Kr=[],la=0;function jr(t,e,a,i){let r=t.getTransform(),s=Math.max(0,Math.floor(e.x*r.a+r.e)),d=Math.max(0,Math.floor(e.y*r.d+r.f)),l=Math.min(t.canvas.width,Math.ceil((e.x+e.w)*r.a+r.e))-s,c=Math.min(t.canvas.height,Math.ceil((e.y+e.h)*r.d+r.f))-d;if(l<1||c<1)return;let h=Kr[la]??=[document.createElement("canvas"),document.createElement("canvas")],w=h.map(S=>(S.width=l,S.height=c,S.getContext("2d"))),[m,v]=w;if(!m||!v)return void i();m.drawImage(t.canvas,s,d,l,c,0,0,l,c),t.save(),t.beginPath(),t.rect(e.x,e.y,e.w,e.h),t.clip(),la++;try{i()}finally{la--,t.restore()}v.drawImage(t.canvas,s,d,l,c,0,0,l,c);try{for(let[S,A]of[[m,"destination-out"],[v,"destination-in"]])S.globalCompositeOperation=A,S.setTransform(r.a,0,0,r.d,r.e-s+e.x*r.a,r.f-d+e.y*r.d),ja(S,a,e.w,e.h),S.setTransform(1,0,0,1,0,0),S.globalCompositeOperation="source-over"}catch{return}t.save(),t.setTransform(1,0,0,1,0,0),t.globalAlpha=1,t.filter="none",t.clearRect(s,d,l,c),t.drawImage(h[0],s,d),t.globalCompositeOperation="lighter",t.drawImage(h[1],s,d),t.restore()}function Zr(t,e){let a=t.position!=="static",i=(a||e)&&t.zIndex!=="auto"&&parseInt(t.zIndex,10)||0;return i?[i<0?0:3,i]:[a||t.opacity!=="1"||t.transform!=="none"||t.filter!=="none"||t.isolation==="isolate"||(t.backdropFilter||"none")!=="none"?2:1,0]}function Jr(t,e){if(!t||t==="none")return null;let a=/^path\((?:[a-z-]+\s*,\s*)?["'](.*)["']\)$/s.exec(t);if(a){let W=new Path2D;return W.addPath(new Path2D(a[1]),new DOMMatrix().translate(e.x,e.y)),W}let i=/^inset\((.*)\)$/s.exec(t);if(!i)return null;let[r,s=""]=i[1].split(/\s+round\s+/),d=(W,G)=>W.endsWith("%")?parseFloat(W)/100*G:parseFloat(W)||0,l=r.trim().split(/\s+/),c=d(l[0],e.h),h=d(l[1]??l[0],e.w),w=d(l[2]??l[0],e.h),m=d(l[3]??l[1]??l[0],e.w),v=Math.max(0,e.w-m-h),S=Math.max(0,e.h-c-w),A=new Path2D;return A.roundRect(e.x+m,e.y+c,v,S,Math.min(s?d(s.trim().split(/\s+/)[0],Math.min(v,S)):0,v/2,S/2)),A}var Qr=["Top","Right","Bottom","Left"],un=(t,e)=>[2*t[0]-e[0],2*t[1]-e[1]],qa=t=>t.width<=0||t.height<=0||t.width<=1&&t.height<=1,ua;function eo(t){if(ua?.of===t)return ua.is;let e;try{e=Intl.getCanonicalLocales(t)[0]}catch{}return ua={of:t,is:e},e}function Nn(t,e,a){let{origin:i,region:r,pinnedIn:s,skip:d,onStale:l,cacheKey:c=document.documentElement.className,found:h}=a,w=i.left,m=i.top,v=[],S=g=>!r||g.right>r.left&&g.left<r.right&&g.bottom>r.top&&g.top<r.bottom,A=eo(document.documentElement.lang),W=document.createRange(),G=(g,f,T=!1,k=getComputedStyle(g),I)=>{if(d?.(g))return;let D=k.display;if(D==="none"||k.visibility==="hidden")return;let V=f*Number(k.opacity);if(V<.01)return;let j=T||g===e?"":k.position;if(j==="fixed"||j==="sticky"){v.push({element:g,opacity:f}),h?.pinned.push(g);return}let se=()=>{let Z=/flex|grid/.test(D),q=[];if(k.contentVisibility==="hidden")return;let J=g instanceof HTMLDetailsElement&&!g.open?g.querySelector(":scope > summary"):void 0;for(let te of g.childNodes){if(J!==void 0&&te!==J)continue;if(!(te instanceof Element)){q.push({node:te,childStyle:null,layer:1,z:0});continue}let ee=getComputedStyle(te),N,ve=ee.position;if(ve!=="fixed"&&ve!=="sticky"&&ee.display!=="contents"&&(N=te.getBoundingClientRect(),qa(N)||!S(N)))continue;let[de,B]=Zr(ee,Z);q.push({node:te,childStyle:ee,layer:de,z:B,rect:N})}q.sort((te,ee)=>te.layer-ee.layer||te.z-ee.z);for(let{node:te,childStyle:ee,rect:N}of q)ee?G(te,V,!1,ee,N):te.nodeType===Node.TEXT_NODE&&(t.globalAlpha=V,$r(t,te,k,w,m,A,S,W))};if(D==="contents"){se();return}let Y=I??g.getBoundingClientRect();if(qa(Y)||!S(Y))return;if(h){if(T)h.touched=!0;else if(!h.loose){let Z=g.style;h.loose=k.animationName!=="none"||k.backgroundImage!=="none"&&k.backgroundAttachment.includes("fixed")||!!Z&&!!(Z.transform||Z.translate||Z.rotate||Z.scale)}}let ae={x:Y.left-w,y:Y.top-m,w:Y.width,h:Y.height},me=Jr(k.clipPath,ae);me&&(t.save(),t.clip(me));try{let Z=Yr(k,ae);Z?jr(t,ae,Z,()=>_(g,k,Y,ae,V,se,D==="inline")):_(g,k,Y,ae,V,se,D==="inline")}finally{me&&t.restore()}},C=(g,f,T)=>{let k=g.backgroundClip!=="text",I=k?g.backgroundColor:"";if(k&&En(I)&&(t.beginPath(),t.roundRect(f.x,f.y,f.w,f.h,T()),t.fillStyle=I,t.fill()),k&&g.backgroundImage!=="none"){let D={...f};r&&(D.x=Math.max(f.x,r.left-w),D.y=Math.max(f.y,r.top-m),D.w=Math.min(f.x+f.w,r.right-w)-D.x,D.h=Math.min(f.y+f.h,r.bottom-m)-D.y);let V=g.backgroundAttachment.includes("fixed")?{x:-w,y:-m,w:innerWidth,h:innerHeight}:f;t.save(),t.beginPath(),t.roundRect(f.x,f.y,f.w,f.h,T()),t.clip(),qr(t,g,V,D,l),t.restore()}if(g.borderWidth!=="0px"){let D=Qr.map(q=>({width:parseFloat(g[`border${q}Width`])||0,line:g[`border${q}Style`],color:g[`border${q}Color`]})),[V,j,se,Y]=D.map(q=>q.width),ae=D.every(q=>q.width===V&&q.line===D[0].line&&q.color===D[0].color),me=[[f.x,f.y],[f.x+f.w,f.y],[f.x+f.w,f.y+f.h],[f.x,f.y+f.h]],Z=[[f.x+Y,f.y+V],[f.x+f.w-j,f.y+V],[f.x+f.w-j,f.y+f.h-se],[f.x+Y,f.y+f.h-se]];D.forEach(({width:q,line:J,color:te},ee)=>{if(!(!(q>0)||J==="none"||!En(te)||ae&&ee>0)){if(t.save(),t.beginPath(),ae)t.roundRect(f.x+q/2,f.y+q/2,f.w-q,f.h-q,Wr(T(),q/2));else{let[N,ve,de,B]=[me[ee],me[(ee+1)%4],Z[(ee+1)%4],Z[ee]];$a(T())&&(t.roundRect(f.x,f.y,f.w,f.h,T()),t.clip(),t.beginPath());for(let[Le,H]of[un(N,B),un(ve,de),un(de,ve),un(B,N)])t.lineTo(Le,H);t.clip(),t.beginPath();let ye=[(N[0]+B[0])/2,(N[1]+B[1])/2],ke=[(ve[0]+de[0])/2,(ve[1]+de[1])/2];t.moveTo(...un(ye,ke)),t.lineTo(...un(ke,ye))}t.lineWidth=q,t.strokeStyle=te,t.setLineDash(J==="dashed"?[4,3]:[]),t.stroke(),t.restore()}})}},_=(g,f,T,k,I,D,V)=>{let j,se=()=>j??=Oa(f,T.width,T.height),Y=/blur\(([\d.]+)px\)/.exec(f.backdropFilter);Y&&Vr(t,k,se(),Number(Y[1])),t.globalAlpha=I;let ae=V?g.getClientRects():void 0;if(ae&&ae.length>1){let Z=(f.boxDecorationBreak||f.getPropertyValue("-webkit-box-decoration-break"))==="clone",q=f.direction==="rtl",J=0;for(let ee of ae)J+=ee.width;let te=0;for(let ee of ae){let N={x:ee.left-w,y:ee.top-m,w:ee.width,h:ee.height};t.save(),t.beginPath(),t.rect(N.x,N.y,N.w,N.h),t.clip(),Z||(N.x-=q?J-te-ee.width:te,N.w=J),te+=ee.width;let ve;C(f,N,()=>ve??=Oa(f,N.w,N.h)),t.restore()}}else C(f,k,se);if(g instanceof SVGSVGElement){f.color;return}if(g instanceof HTMLCanvasElement){g.width&&g.height&&Rn(g)&&t.drawImage(g,k.x,k.y,k.w,k.h);return}if(g instanceof HTMLImageElement){let Z=g.currentSrc||g.src;if(!Z)return;let q=g.complete&&g.naturalWidth&&Rn(g,Z)?g:Ya(Z);Va(q,l)&&Rn(q,Z)&&Ia(t,q,q.naturalWidth,q.naturalHeight,k,se(),f);return}if(g instanceof HTMLVideoElement){g.readyState>=2&&g.videoWidth&&Rn(g,g.currentSrc)&&Ia(t,g,g.videoWidth,g.videoHeight,k,se(),f);return}let me=g!==e&&f.overflow!=="visible"&&g!==document.body&&g!==document.documentElement;me&&(t.save(),t.beginPath(),t.roundRect(k.x,k.y,k.w,k.h,se()),t.clip()),D(),me&&t.restore()};G(e,1);for(let g=0;g<v.length;g++){if(s){let f=v[g].element.getBoundingClientRect();if(!(f.right>s.left&&f.left<s.right&&f.bottom>s.top&&f.top<s.bottom))continue}G(v[g].element,v[g].opacity,!0)}t.globalAlpha=1}var ot={span:420,reach:1.15,in:360,release:220,run:1100,ramp:140,ringIn:120,peek:.08,tight:28,pull:.16,falloff:.45,haze:16,crest:22,trough:8,wake:14,split:2},to=120,no=`#version 300 es
in vec2 aPos;
out vec2 vUV;
void main() {
  vUV = aPos * 0.5 + 0.5;
  vUV.y = 1.0 - vUV.y;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`,ao=`#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uPage;
uniform vec2  uRes;     // the field, CSS px
uniform float uDpr;
uniform vec2  uO;       // the point, CSS px from the field's top left
uniform float uSpan;    // the length the lean is measured by, CSS px
uniform float uReach;   // where the field ends, CSS px from the point
uniform float uScale;   // 0..1, how hard the page moves, by the span
uniform float uGather;  // 0..1, pull towards the point (a lean its caller drives: up to 2)
uniform float uHaze;    // 0..1, how much the gather softens
uniform float uFront;   // the crest, CSS px from the point
uniform float uWidth;   // crest half-width, CSS px
uniform float uRing;    // 0..1, ripple strength (fades as it travels)
uniform vec2  uLean;    // the pull at the point, and the share of the span it fades over
uniform vec4  uWave;    // the haze, the crest, the trough and the wake, CSS px
uniform float uSplit;   // how far apart the colours are read at the crest, CSS px
uniform vec4  uKeep;    // what is left as it is: its centre and its half size, CSS px (no size: nothing is)
uniform float uKeepR;   // its corner radius, CSS px
uniform float uKeepSoft; // how far in from its edge the picture fades out, CSS px (0: at the edge)

vec4 page(vec2 p, float lod) {
  return textureLod(uPage, clamp(p / uRes, vec2(0.0), vec2(1.0)), lod);
}

vec4 soft(vec2 p, float r) {
  if (r < 0.4) return page(p, 0.0);
  float lod = max(0.0, log2(r * uDpr / 5.0));
  vec4 acc = page(p, lod);
  for (int i = 1; i < 16; i++) {
    float fi = float(i);
    float a = fi * 2.39996;
    acc += page(p + vec2(cos(a), sin(a)) * sqrt(fi / 16.0) * r, lod);
  }
  return acc / 16.0;
}

void main() {
  vec2 px = vUV * uRes;
  vec2 d = px - uO;
  float dist = length(d);
  vec2 dir = dist > 0.001 ? d / dist : vec2(0.0);
  // The field ends where nothing is moved any more: past it the page itself shows.
  float within = 1.0 - smoothstep(0.6 * uReach, uReach, dist);

  // Gather: read further out near the point, so the page there is drawn in towards it. The
  // softening rings it: the point is where something is about to stand, and the blur comes in around it.
  float near = exp(-dist / (uLean.y * uSpan));
  vec2 move = d * uGather * uLean.x * near;
  float blur = uHaze * uWave.x * uScale * near * near * smoothstep(48.0, 48.0 + 0.22 * uSpan, dist);

  // The crest pushes the page on as it passes and a weaker trough behind it pulls back, so the
  // surface ripples and springs flat. It runs out of the point, every way alike.
  float u = (dist - uFront) / uWidth;
  float crest = exp(-u * u);
  float trough = exp(-pow(abs((u + 2.6) / 1.4), 2.0));
  move -= dir * (crest * uWave.y - trough * uWave.z) * uRing * uScale;
  // Heaviest just behind the crest, easing out ahead of it and over a longer run behind.
  blur += uWave.w * uScale * uRing * exp(-pow(abs((u * 0.5 + 0.2) / 0.9), 2.0));

  move *= within;
  blur *= within;

  // The picture shows only where it differs from the page under it.
  float shown = smoothstep(0.2, 1.2, length(move) + blur);
  // What was pressed is left as it is, live: the page leans in around it.
  if (uKeep.z > 0.0) {
    vec2 q = abs(px - uKeep.xy) - uKeep.zw + uKeepR;
    // (A box of room around what was pressed lets the picture go softly, over its room: light
    // that reaches past the glass, a lit thumb's halo, fades there and is not cut off on a line.)
    shown *= smoothstep(-0.5 - uKeepSoft, 0.5, length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uKeepR);
  }
  // Where it does not show, the picture is not read at all. (Only this: the lines above stay as
  // they are written. Keeping the ripple's own lines for when a ripple runs would spare three
  // exponentials a pixel, and the compiler then rounds one value in two million another way.)
  if (shown <= 0.0) {
    outColor = vec4(0.0);
    return;
  }

  vec2 sp = px + move;
  vec4 col = soft(sp, blur);

  // A hairline of colour either side of the crest, as soft as the page around it.
  float split = crest * uRing * uSplit * uScale * within;
  if (split > 0.3) {
    float lod = max(0.0, log2(blur * uDpr / 5.0));
    col.r = page(sp + dir * split, lod).r;
    col.b = page(sp - dir * split, lod).b;
  }

  outColor = vec4(col.rgb * shown, shown);
}`,In=.19;function ro(t,e,a,i){let r=l=>l*t*Math.exp(-l/a)+e*Math.exp(-2*l/a);if(t*a/Math.E+e*Math.exp(-96/a)<In)return 0;if(r(i)>=In)return i;let s=Math.min(a,i);if(r(s)<In)return s;let d=i;for(let l=0;l<24;l++){let c=(s+d)/2;r(c)>=In?s=c:d=c}return d}var cn;function Ja(){if(cn!==void 0)return cn;cn=null;let t=document.createElement("canvas"),e=t.getContext("webgl2",{alpha:!0,premultipliedAlpha:!0,antialias:!1,depth:!1,stencil:!1}),a=document.createElement("canvas"),i=a.getContext("2d");if(!e||!i)return null;let r=(w,m)=>{let v=e.createShader(w);return v?(e.shaderSource(v,m),e.compileShader(v),v):null},s=r(e.VERTEX_SHADER,no),d=r(e.FRAGMENT_SHADER,ao),l=e.createProgram();if(!s||!d||!l)return null;if(e.attachShader(l,s),e.attachShader(l,d),e.linkProgram(l),!e.getProgramParameter(l,e.LINK_STATUS)){for(let w of[s,d])e.getShaderParameter(w,e.COMPILE_STATUS)||console.warn("[liquid-glass] gather shader failed to compile",e.getShaderInfoLog(w));return null}e.useProgram(l),e.bindBuffer(e.ARRAY_BUFFER,e.createBuffer()),e.bufferData(e.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),e.STATIC_DRAW);let c=e.getAttribLocation(l,"aPos");e.enableVertexAttribArray(c),e.vertexAttribPointer(c,2,e.FLOAT,!1,0,0),e.uniform1i(e.getUniformLocation(l,"uPage"),0);let h={};for(let w of["uRes","uDpr","uO","uSpan","uReach","uScale","uGather","uHaze","uFront","uWidth","uRing","uLean","uWave","uSplit","uKeep","uKeepR","uKeepSoft"])h[w]=e.getUniformLocation(l,w);return t.setAttribute("aria-hidden","true"),t.setAttribute("data-glass-skip",""),t.setAttribute("data-glass-gather",""),t.addEventListener("webglcontextlost",()=>{hn?.end(),cn=null}),cn={canvas:t,gl:e,at:h,tex:null,tw:0,th:0,picture:a,ctx:i},cn}var hn=null;function oo(t,e,a,i){if(!io())return null;let r=jt(),s=Ja();if(!r||!s)return null;let{canvas:d,gl:l,at:c,picture:h,ctx:w}=s,m=Math.max(120,e.span??ot.span),v=m*ot.reach,S=Math.max(0,Math.floor(t.x-v)),A=Math.max(0,Math.ceil(e.above??0),Math.floor(t.y-v)),W=Math.min(innerWidth,Math.ceil(t.x+v)),G=Math.min(innerHeight,Math.ceil(t.y+v)),C=W-S,_=G-A;if(C<8||_<8)return null;let g=Math.min(2,devicePixelRatio||1),f=hn?.gather??0;hn?.end();let T=H=>H.hasAttribute("data-glass-skip")||!!e.skip?.(H),k=!1,I=()=>{k=!1,w.setTransform(g,0,0,g,0,0),w.fillStyle=Kt(document.body),w.fillRect(0,0,C,_),Nn(w,document.body,{origin:{left:S,top:A},region:{left:S,top:A,right:W,bottom:G},skip:T,onStale:()=>{k=!0}}),l.texSubImage2D(l.TEXTURE_2D,0,0,0,l.RGBA,l.UNSIGNED_BYTE,h),l.generateMipmap(l.TEXTURE_2D)},D=()=>document.getAnimations().some(H=>{if(H.playState!=="running")return!1;let we=H.effect?.target;if(!we)return!1;for(let $e=we;$e;$e=$e.parentElement)if(T($e))return!1;let re=we.getBoundingClientRect();return re.width>0&&re.height>0&&re.right>S&&re.left<W&&re.bottom>A&&re.top<G});h.width=Math.round(C*g),h.height=Math.round(_*g),d.width=h.width,d.height=h.height,d.style.left=`${S}px`,d.style.top=`${A}px`,d.style.width=`${C}px`,d.style.height=`${_}px`,l.viewport(0,0,d.width,d.height),l.activeTexture(l.TEXTURE0),!s.tex||s.tw!==h.width||s.th!==h.height?(s.tex&&l.deleteTexture(s.tex),s.tex=l.createTexture(),l.bindTexture(l.TEXTURE_2D,s.tex),l.texParameteri(l.TEXTURE_2D,l.TEXTURE_WRAP_S,l.CLAMP_TO_EDGE),l.texParameteri(l.TEXTURE_2D,l.TEXTURE_WRAP_T,l.CLAMP_TO_EDGE),l.texParameteri(l.TEXTURE_2D,l.TEXTURE_MAG_FILTER,l.LINEAR),l.texParameteri(l.TEXTURE_2D,l.TEXTURE_MIN_FILTER,l.LINEAR_MIPMAP_LINEAR),l.texStorage2D(l.TEXTURE_2D,Math.floor(Math.log2(Math.max(h.width,h.height)))+1,l.RGBA8,h.width,h.height),s.tw=h.width,s.th=h.height):l.bindTexture(l.TEXTURE_2D,s.tex),I();let V=performance.now(),j=F(m/600,.25,1),se=.5*v/Math.sqrt(ot.tight);l.uniform2f(c.uRes,C,_),l.uniform1f(c.uDpr,g),l.uniform2f(c.uO,t.x-S,t.y-A),l.uniform1f(c.uSpan,m),l.uniform1f(c.uReach,v),l.uniform1f(c.uScale,j),l.uniform1f(c.uWidth,se);let Y=ot.pull,ae=ot.falloff*m,me=(e.haze??ot.haze)*j;l.uniform2f(c.uLean,Y,ot.falloff),l.uniform4f(c.uWave,e.haze??ot.haze,ot.crest,ot.trough,ot.wake),l.uniform1f(c.uSplit,ot.split);let Z=e.keep&&parseFloat(getComputedStyle(e.keep).borderTopLeftRadius)||0,q=Math.max(0,e.soft??0),J="",te=()=>{let H=e.keep?.getBoundingClientRect(),we=H?`${H.left},${H.top},${H.width},${H.height}`:"";if(!H||we===J)return;J=we,l.uniform4f(c.uKeep,H.left+H.width/2-S,H.top+H.height/2-A,H.width/2,H.height/2),l.uniform1f(c.uKeepR,Math.min(H.width/2,H.height/2,Z));let re=e.keep instanceof HTMLElement&&e.keep.offsetWidth?H.width/e.keep.offsetWidth:1;l.uniform1f(c.uKeepSoft,q*re)};l.uniform4f(c.uKeep,0,0,0,0),l.uniform1f(c.uKeepR,0),l.uniform1f(c.uKeepSoft,0),te();let ee=performance.now(),N=!1,ve=()=>{},de=()=>{N||(N=!0,ve(),removeEventListener("scroll",B,{capture:!0}),removeEventListener("resize",de),d.remove(),hn===ye&&(hn=null))},B=()=>{i?.()||de()},ye={end:de,gather:f};hn=ye;let ke=!0,Le=()=>{if(N)return!1;let H=performance.now();i?.()||(k?I():H-V>=to&&(V=H,D()&&I())),e.keep?.isConnected&&!i?.()&&te();let we=a(H-ee,f,v);if(!we)return de(),!1;ye.gather=we.gather;let re=we.ring>0?v:ro(Math.abs(we.gather)*Y,Math.abs(we.haze)*me,ae,v);if(re<=0)return ke||(ke=!0,l.clearColor(0,0,0,0),l.clear(l.COLOR_BUFFER_BIT)),!0;ke=!1,l.uniform1f(c.uGather,we.gather),l.uniform1f(c.uHaze,we.haze),l.uniform1f(c.uFront,we.front),l.uniform1f(c.uRing,we.ring),l.clearColor(0,0,0,0),l.clear(l.COLOR_BUFFER_BIT);let $e=Math.max(0,Math.floor((t.x-S-re-1)*g)),Fe=Math.min(d.width,Math.ceil((t.x-S+re+1)*g)),U=Math.max(0,Math.floor((t.y-A-re-1)*g)),Ke=Math.min(d.height,Math.ceil((t.y-A+re+1)*g)),Se=Fe-$e<d.width||Ke-U<d.height;return Se&&(l.enable(l.SCISSOR_TEST),l.scissor($e,d.height-Ke,Math.max(0,Fe-$e),Math.max(0,Ke-U))),l.drawArrays(l.TRIANGLES,0,3),Se&&l.disable(l.SCISSOR_TEST),!0};return addEventListener("scroll",B,{capture:!0,passive:!0}),addEventListener("resize",de),l.clearColor(0,0,0,0),l.clear(l.COLOR_BUFFER_BIT),document.body.appendChild(d),ve=r.drive(Le),{end:de,canvas:d}}function io(){return typeof window>"u"||document.hidden||matchMedia("(prefers-reduced-motion: reduce)").matches?!1:!!jt()&&!!Ja()}var Za=2;function Qa(t,e={}){let a=0,i=0,r=0,s=0,d=!1,l=oo(t,e,(c,h,w)=>({gather:a,haze:i,front:r*w,ring:s}),()=>d);return l&&{lean:(c,h=c)=>{a=F(c,0,Za),i=F(h)},ripple:(c,h)=>{r=F(c),s=F(h,0,Za)},still:()=>{d=!0},end:l.end,canvas:l.canvas}}var kn={colorful:{colors:[[255,201,21],[126,196,255],[180,40,230],[235,100,160],[255,176,122],[154,160,255],[127,217,238]],ahead:[255,122,182],behind:[90,190,255]},green:{colors:[[53,186,0],[140,235,90],[0,196,110],[190,250,130],[40,160,60],[110,225,160],[90,210,40]],ahead:[196,255,120],behind:[0,150,70]},ocean:{colors:[[40,120,255],[90,200,255],[20,80,200],[120,230,240],[60,150,255],[150,180,255],[0,180,220]],ahead:[150,230,255],behind:[30,70,220]},sunset:{colors:[[255,140,60],[255,90,120],[255,200,80],[240,70,90],[255,170,120],[220,90,200],[255,120,80]],ahead:[255,220,120],behind:[200,60,160]},mono:{colors:[[240,240,245],[200,205,215],[255,255,255],[170,175,190],[225,228,235],[190,195,205],[245,245,250]],ahead:[255,255,255],behind:[160,165,180]}};var nr={colorful:{colors:[[255,186,0],[70,160,255],[180,40,230],[235,90,150],[255,140,80],[120,110,255],[40,190,220]],ahead:[235,90,150],behind:[70,160,255]},green:{colors:[[53,186,0],[40,160,60],[0,196,110],[90,210,40],[0,150,70],[60,200,120],[70,180,20]],ahead:[53,186,0],behind:[0,150,70]},ocean:{colors:[[40,120,255],[20,80,200],[60,150,255],[0,140,220],[30,70,220],[90,130,255],[0,160,230]],ahead:[60,150,255],behind:[30,70,220]},sunset:{colors:[[255,140,60],[255,90,120],[240,150,40],[240,70,90],[255,120,80],[220,90,200],[235,100,60]],ahead:[255,140,60],behind:[200,60,160]},mono:{colors:[[150,154,162],[120,124,134],[175,178,186],[105,109,118],[140,144,152],[165,168,176],[128,132,140]],ahead:[175,178,186],behind:[100,104,112]}};function so(t){for(let e in kn)if(kn[e]===t)return nr[e];return t}var dn={colour:.6,blur:.35,trail:.5};function ar(t){let e={...t};return e.strength*=dn.colour,e.rimStrength*=dn.colour,e.hairlineOpacity*=dn.colour,e.gatherGlow*=dn.colour,e.blur*=dn.blur,e.blurBehind*=dn.trail,(t.palette===kn.mono||t.palette===nr.mono)&&(e.hairlineOpacity=0),e.palette=so(t.palette),e}function rr(t){let e={type:t,anticipation:.5,travel:2.28,launchGap:0,linger:-.35,rimFade:3.03,returnSpeed:1.45,pull:24,inhale:56,gatherGlow:.33,gatherDots:1,amplitude:34,lensWidth:150,aberration:.78,swell:22,blur:18,blurAhead:90,blurBehind:240,lead:130,tail:300,strength:.92,rimWidth:14,rimUnevenness:1,rimStrength:.82,rimSoftness:343,cornerRadius:62,rimPulse:.6,hairlineWidth:1.5,hairlineOpacity:.9,hairlineWhite:.95,hairlineLinger:.47,hairlineFade:3,orientation:.5,particleCount:64,particleSize:1.8,particleReach:150,particleFlight:30,particleGap:24,particleLife:2.19,particleSpread:1,palette:kn.colorful};return t!=="center"?e:{...e,anticipation:.25,travel:3.43,rimFade:2.51,hairlineLinger:.96,strength:.6,rimStrength:.6,aberration:0,gatherGlow:0,gatherDots:0,particleCount:89,particleLife:3.93,particleSpread:.64,palette:kn.green,cornerRadius:48,pull:14.4,inhale:33.6,amplitude:20.4,lensWidth:90,swell:13.2,blur:10.8,blurAhead:54,blurBehind:144,lead:78,tail:180,rimSoftness:205.8,particleReach:90,particleFlight:18,particleGap:11}}function da(t){return t.anticipation+Math.max(t.travel*.6,t.linger+t.rimFade,t.linger+t.hairlineLinger+t.hairlineFade,t.particleLife)}function fa(t,e,a,i){let r=(s,d,l)=>{let c=1-s;return 3*c*c*s*d+3*c*s*s*l+s*s*s};return s=>{if(s<=0)return 0;if(s>=1)return 1;let d=0,l=1;for(let c=0;c<24;c++){let h=(d+l)/2;r(h,t,a)<s?d=h:l=h}return r((d+l)/2,e,i)}}var or=fa(.22,1,.36,1),Tn=[.22,1,.36,1],er=or;function lo(t){let e=t.easeX1??.22,a=t.easeY1??1,i=t.easeX2??.36,r=t.easeY2??1;return e===.22&&a===1&&i===.36&&r===1?or:((e!==Tn[0]||a!==Tn[1]||i!==Tn[2]||r!==Tn[3])&&(Tn=[e,a,i,r],er=fa(Math.min(Math.max(e,0),1),a,Math.min(Math.max(i,0),1),r)),er)}var tr=fa(.42,0,.58,1),ht=(t,e,a)=>{let i=Math.min(Math.max((a-t)/(e-t),0),1);return i*i*(3-2*i)};function ma(){return{ox:0,oy:0,tilt:0,spine:0,radius:0,moved:0,squash:1,time:0,energy:0,swell:0,width:0,height:0,gravity:0,glow:0,clearRadius:0,hairClearRadius:0,rim:0,sparkle:0,flying:0,launched:!1,hasCleared:!1,ring:!1,sideways:!1,hold:0}}var fn=60,uo=1.4,co=.22,ho=.5,fo=100,mo=.45,po=.2,go=.55;function ir(t,e,a,i,r,s,d){let l=da(r),c=Math.min(Math.max(t,0),1)*l,h=c-r.anticipation,w=ht(0,Math.max(r.anticipation,.001),c),m=Math.min(Math.max(h/r.travel,0),1),v=lo(r)(m),S=r.type==="center",A=r.type==="horizontal",W=S?1:uo,G=e.x+e.w/2,C=e.y+e.h/2,_=Math.min(e.w,e.h)/2,g=A?e.h:e.w,f=S?0:Math.max(0,g/2-_),T=A?Math.PI/2:0,k=Math.cos(T),I=Math.sin(T),D=0;if(!S&&s){let ke=A?s.y-C:s.x-G;D=Math.min(Math.max(ke/Math.max(g/2,1),-1),1)}let V=D*g/2*r.orientation,j=D*r.orientation*mo,se=T+j,Y=ht(0,.45,v),ae=Math.cos(se),me=Math.sin(se),Z=0;for(let ke=0;ke<4;ke++){let Le=(ke&1?a:0)-G-V*k,H=(ke&2?i:0)-C-V*I;Z=Math.max(Z,Math.hypot((ae*Le+me*H)*W,-me*Le+ae*H))}let q=Z+(r.swell+fn)*W,J=1-ht(po,go,m),te=_+Math.max(r.launchGap,0),ee=h<0?te+r.inhale*(1-w):te+(q+fo-te)*v,N=Math.min(ho*Math.max(r.gatherGlow,0),1),ve=_-r.rimSoftness,de=Z+(r.rimSoftness+r.swell)*W,B=d??ma(),ye=ht(0,.1,v);return B.ox=G+V*ye*k,B.oy=C+V*ye*I,B.tilt=T+j*ye,B.spine=f*(1-Y),B.radius=ee,B.moved=v,B.squash=1+(W-1)*ht(0,.5,v),B.time=c,B.energy=ht(0,.05,m)*J,B.swell=r.swell*ht(0,.3,v),B.width=a,B.height=i,B.gravity=r.pull*w*(1-ht(0,co,h)),B.glow=h<0?N*w:(N+(1-N)*ht(0,.07,m))*J,B.clearRadius=ve+(de-ve)*tr((h-r.linger)/Math.max(r.rimFade,.01)),B.hairClearRadius=ve+(de-ve)*tr((h-r.linger-r.hairlineLinger)/Math.max(r.hairlineFade,.01)),B.rim=r.rimStrength*ht(0,.1,m)*(1-ht(.9,1,c/l)),B.sparkle=ht(0,Math.max(r.anticipation,.001)*.35,c),B.flying=Math.max(h,0),B.launched=h>0,B.hasCleared=ee>q,B.ring=S,B.sideways=A,B.hold=S?_:0,B}var Jt=7,bo=new Float32Array(Jt*3),ha=(t,e,a)=>{let i=Math.sin(t*e+a)*43758.5453;return i-Math.floor(i)};function sr(t,e,a,i,r){let s=Math.max(e/2-i,0),d=Math.max(a/2-i,0),l=4*(s+d+.5*Math.PI*i),c=bo;for(let h=0;h<Jt;h++){let w=ha(h,12.9898,1.3),m=ha(h,78.233,4.1),v=ha(h,39.425,2.7),S=l*(h+.35*w)/Jt+t*(-22+44*m)*(1+2*r),A=l/Jt*(.2+.25*v),W=(.25+.3*r)*Math.sin(t*(1.1+1.2*w)*(1+r)+h*2.4);c[h*3]=S,c[h*3+1]=A,c[h*3+2]=(.2+2.6*m)*(1+W)}return c}var wo=.22,xo=.3,Wn=(t,e,a)=>{let i=Math.sin(t*12.9898+e*78.233+a*37.719)*43758.5453;return i-Math.floor(i)};function lr(t){let e=[];for(let a=0;a<Math.round(t.particleCount);a++){let i=a+1,r=d=>i*d%1,s=r(.5497004779);e.push({index:i,column:(r(.7548776662)*2-1)*.92,heading:r(.7548776662)*2*Math.PI,pace:.35+.72*Math.sqrt(r(.8191725134)),drift:15+50*r(.6710436067),sway:3+11*r(.4142135624),swayRate:2.5+3.5*r(.7320508076),twinkleRate:8+12*r(.2360679775),phase:r(.6180339887)*2*Math.PI,life:t.particleLife*(.4+.6*r(.6457513111)),size:t.particleSize*(.55+.45*s*s),brightness:.3+.7*r(.6055512755),hop:.16+.14*r(.1231056256),hopOffset:r(.472135955)})}return e}function ur(t,e,a,i,r={x:0,y:0,a:0}){let s=.5+.5*Math.sin(e.time*t.twinkleRate+t.phase),d=t.brightness*(.7+.3*s),l=Math.min(Math.max(i.particleSpread,0),1),c=a.x+a.w/2,h=a.y+a.h/2;if(!e.launched){let g=e.time/t.hop+t.hopOffset,f=Math.floor(g),T=g-f,k=ht(0,.25,T)*(1-ht(.55,1,T)),I=1-ht(i.anticipation*.75,i.anticipation,e.time),D=e.sparkle*k*I*d*i.gatherDots;if(e.ring){let B=Wn(t.index,f,1)*2*Math.PI,ye=Math.min(a.w,a.h)/2+i.particleGap+i.particleFlight,Le=ye+Math.max(i.particleReach-ye,0)*Wn(t.index,f,2)-i.particleFlight*T*T;return r.x=c+Math.cos(B)*Le,r.y=h+Math.sin(B)*Le,r.a=D,r}let V=(e.sideways?a.h:a.w)/2,j=(e.sideways?a.w:a.h)/2,se=(Wn(t.index,f,1)*2-1)*(V+24),Y=i.particleGap+i.particleFlight,ae=Y+Math.max(i.particleReach-Y,0)*Wn(t.index,f,2),me=Math.min(a.w,a.h)/2,Z=j+ae,q=Math.min(Math.max(se,-V+me),V-me),J=e.sideways?c+Z:c+se,te=e.sideways?h+se:h-Z,ee=(e.sideways?c+j:c+q)-J,N=(e.sideways?h+q:h-j)-te,ve=Math.max(Math.hypot(ee,N),1),de=i.particleFlight*T*T;return r.x=J+ee/ve*de,r.y=te+N/ve*de,r.a=D,r}let m=(1-ht(t.life*.55,t.life,e.flying))*d,v=t.sway*Math.sin(t.swayRate*e.flying+t.phase)*Math.min(e.flying/.25,1);if(e.ring){let g=Math.min(a.w,a.h)/2,f=g+((e.radius-g)*t.pace+t.drift*e.flying)*l,T=Math.cos(t.heading),k=Math.sin(t.heading);return r.x=e.ox+T*f-k*v,r.y=e.oy+k*f+T*v,r.a=m,r}let S=Math.min(a.w,a.h)/2,A=1+wo*e.moved*t.pace*l,W=t.column*(e.sideways?a.h:a.w)/2*A+v,G=(S+(e.radius-S)*t.pace*l)*(1-xo*t.column*t.column)+t.drift*e.flying*l,C=Math.cos(e.tilt),_=Math.sin(e.tilt);return r.x=e.ox+C*W+_*G,r.y=e.oy+_*W-C*G,r.a=m,r}function Xn(t){let e=c=>{let h=c/255;return h<=.04045?h/12.92:Math.pow((h+.055)/1.055,2.4)},[a,i,r]=[e(t[0]),e(t[1]),e(t[2])],s=Math.cbrt(.4122214708*a+.5363325363*i+.0514459929*r),d=Math.cbrt(.2119034982*a+.6806995451*i+.1073969566*r),l=Math.cbrt(.0883024619*a+.2817188376*i+.6299787005*r);return[.2104542553*s+.793617785*d-.0040720468*l,1.9779984951*s-2.428592205*d+.4505937099*l,.0259040371*s+.7827717662*d-.808675766*l]}var pa=`#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`,vo=`#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uStep;
uniform float uSigma;
out vec4 outColor;
void main() {
  float r = ceil(uSigma * 3.0);
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (float i = -48.0; i <= 48.0; i += 1.0) {
    if (abs(i) > r) continue;
    float w = exp(-0.5 * i * i / (uSigma * uSigma));
    acc += texture(uTex, vUv + uStep * i) * w;
    wsum += w;
  }
  outColor = acc / wsum;
}`,yo=`#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uLod;
out vec4 outColor;
void main() { outColor = textureLod(uTex, vUv, uLod); }`,Mo=`#version 300 es
precision highp float;
uniform vec2 uSize;
uniform vec2 uPx;
uniform float uF[19];
uniform sampler2D uC0;
uniform sampler2D uC1;
uniform sampler2D uC2;
uniform sampler2D uR0;
uniform sampler2D uR1;
uniform sampler2D uR2;
uniform int uContent;
uniform int uRevealed;
uniform int uLens;
uniform int uLive;
uniform int uSame;
uniform int uRound;
uniform float uFloor;
uniform float uRelease;
uniform float uAmplitude;
uniform float uLensWidth;
uniform float uAberration;
uniform float uBlur;
uniform float uBlurAhead;
uniform float uBlurBehind;
uniform float uNear;
uniform vec3 uPal[9];
uniform int uPalCount;
uniform vec3 uAhead;
uniform vec3 uBehind;
uniform float uLead;
uniform float uTail;
uniform float uStrength;
uniform float uRimWidth;
uniform float uRimSoftness;
uniform float uCorner;
uniform float uUneven;
uniform float uPulse;
uniform float uHairW;
uniform float uHairO;
uniform float uHairWhite;
uniform float uLight;
uniform vec3 uLumps[${Jt}];
out vec4 outColor;

const float coverZone = ${fn.toFixed(1)};
const float PI = 3.14159265;

struct Field { float d; vec2 n; vec2 q; vec2 raw; float g; };

float heldAt(vec2 p) {
  if (uF[16] <= 0.0) return 1.0;
  return smoothstep(uF[16] * 0.9, uF[16] * 1.8, length(p - vec2(uF[0], uF[1])));
}

Field fieldAt(vec2 p) {
  vec2 raw = p - vec2(uF[0], uF[1]);
  float cs = cos(uF[14]), sn = sin(uF[14]);
  vec2 q = vec2(cs * raw.x + sn * raw.y, -sn * raw.x + cs * raw.y);
  float spine = uF[2], radius = uF[3], squash = uF[4], time = uF[5], swell = uF[7];
  float mx = q.x * squash;
  vec2 v = vec2(max(abs(mx) - spine, 0.0), q.y);
  float l = max(length(v), 1e-3);
  vec2 grad = vec2(v.x * sign(q.x) * squash, v.y) / l;
  float g = max(length(grad), 1e-3);
  float bend;
  if (uF[15] > 0.5) {
    float a = atan(q.y, q.x);
    bend = 0.62 * sin(2.0 * a + time * 1.1) + 0.38 * sin(3.0 * a - time * 1.5 + 1.7);
  } else {
    float s = mx * 0.0058;
    bend = 0.62 * sin(s + time * 1.1) + 0.38 * sin(s * 2.1 - time * 1.5 + 1.7);
  }
  vec2 n = grad / g;
  Field o;
  o.d = (l - radius) / g + swell * bend;
  o.n = vec2(cs * n.x - sn * n.y, sn * n.x + cs * n.y);
  o.q = q;
  o.raw = raw;
  o.g = g;
  return o;
}

/* The progressive blur, as the stacked blurred copies: near over sharp, far
   over that, each taking over where the last ends.

   Every read names its level. These calls sit inside branches that differ
   from one pixel to the next, where the derivatives a plain texture() picks
   its mip level from are undefined: along each branch's boundary it would
   read a far smaller level, and draw the boundary as a thin dotted line. */
vec3 side(sampler2D a, sampler2D b, sampler2D c, vec2 s, float tn, float tf) {
  vec2 uv = clamp(s, vec2(0.5), uSize - 0.5) / uSize;
  vec3 col = textureLod(a, uv, 0.0).rgb;
  if (tn > 0.0) col = mix(col, textureLod(b, uv, 0.0).rgb, tn);
  if (tf > 0.0) col = mix(col, textureLod(c, uv, 0.0).rgb, tf);
  return col;
}

const vec3 spectrum[5] = vec3[5](
  vec3(0.571, 0.0, 0.0), vec3(0.343, 0.206, 0.0), vec3(0.086, 0.588, 0.086), vec3(0.0, 0.206, 0.343), vec3(0.0, 0.0, 0.571)
);

vec3 lensed(int which, vec2 s, vec2 split, float tn, float tf) {
  if (dot(split, split) < 0.0625) {
    return which == 0 ? side(uC0, uC1, uC2, s, tn, tf) : side(uR0, uR1, uR2, s, tn, tf);
  }
  vec3 o = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    float along = float(i) / 4.0 * 2.0 - 1.0;
    vec3 c = which == 0 ? side(uC0, uC1, uC2, s + split * along, tn, tf) : side(uR0, uR1, uR2, s + split * along, tn, tf);
    o += c * spectrum[i];
  }
  return o;
}

float continuousRectSDF(vec2 p, vec2 halfSize, float radius) {
  float a = min(radius * 1.528665, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - (halfSize - a);
  if (q.x <= 0.0 || q.y <= 0.0) return max(abs(p.x) - halfSize.x, abs(p.y) - halfSize.y);
  const float n = 3.26;
  vec2 u = q / a;
  float norm = pow(pow(u.x, n) + pow(u.y, n), 1.0 / n);
  vec2 gg = pow(u / max(norm, 1e-4), vec2(n - 1.0));
  return (norm - 1.0) * a / max(length(gg), 1e-3);
}

/* The area's edge: the continuous corners of an iOS screen, or the circular
   ones CSS draws. */
float edgeSDF(vec2 p, vec2 halfSize, float radius) {
  if (uRound == 0) return continuousRectSDF(p, halfSize, radius);
  float r = min(radius, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - (halfSize - r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec2 perimeterAt(vec2 p, vec2 halfSize, float r) {
  float ex = max(halfSize.x - r, 0.0);
  float ey = max(halfSize.y - r, 0.0);
  float arc = 0.5 * PI * r;
  float P = 4.0 * (ex + ey + arc);
  float ax = abs(p.x), ay = abs(p.y);
  if (ax > ex && ay > ey) {
    vec2 v = p - vec2(sign(p.x) * ex, sign(p.y) * ey);
    float a, base;
    if (p.x >= 0.0 && p.y < 0.0) { a = atan(v.x, -v.y); base = ex; }
    else if (p.x >= 0.0) { a = atan(v.y, v.x); base = ex + arc + 2.0 * ey; }
    else if (p.y >= 0.0) { a = atan(-v.x, v.y); base = 3.0 * ex + 2.0 * arc + 2.0 * ey; }
    else { a = atan(-v.y, -v.x); base = 3.0 * ex + 3.0 * arc + 4.0 * ey; }
    return vec2(base + r * clamp(a, 0.0, 0.5 * PI), P);
  }
  bool sideHit = ax > ex ? true : (ay > ey ? false : (halfSize.x - ax) < (halfSize.y - ay));
  if (sideHit) return vec2(p.x >= 0.0 ? ex + arc + (p.y + ey) : 3.0 * ex + 3.0 * arc + 2.0 * ey + (ey - p.y), P);
  return vec2(p.y < 0.0 ? (p.x >= 0.0 ? p.x : P + p.x) : ex + 2.0 * arc + 2.0 * ey + (ex - p.x), P);
}

float rimThickness(float s, float P) {
  float t = 0.08;
  for (int i = 0; i < ${Jt}; i++) {
    float ds = s - uLumps[i].x;
    ds -= P * floor(ds / P + 0.5);
    float k = ds / uLumps[i].y;
    t += uLumps[i].z * exp(-k * k);
  }
  return t / 1.0498;
}

float dither(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5; }

vec3 paletteAt(float u) {
  float x = fract(u) * float(uPalCount);
  int i = min(int(x), uPalCount - 1);
  int j = i + 1 == uPalCount ? 0 : i + 1;
  float m = fract(x);
  m = m * m * (3.0 - 2.0 * m);
  return mix(uPal[i], uPal[j], m);
}

vec3 oklabToSRGB(vec3 c) {
  float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
  float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
  float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
  l = l * l * l; m = m * m * m; s = s * s * s;
  vec3 lin = clamp(vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  ), 0.0, 1.0);
  return mix(12.92 * lin, 1.055 * pow(lin, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), lin));
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uPx.y - gl_FragCoord.y) * (uSize.x / uPx.x);

  if (uLive == 0) {
    outColor = vec4(uRevealed == 1 ? textureLod(uR0, p / uSize, 0.0).rgb : textureLod(uC0, p / uSize, 0.0).rgb, 1.0);
    return;
  }

  Field w = fieldAt(p);
  float energy = uF[6], gravity = uF[10];
  float held = heldAt(p);

  // \u2500\u2500\u2500 The two screens, through the swell (waveLens) \u2500\u2500\u2500
  vec2 s = p;
  vec2 split = vec2(0.0);
  if (uLens == 1) {
    float u = w.d / (uLensWidth * (w.d > 0.0 ? 0.85 : 1.5));
    float lift = exp(-u * u);
    float r = max(length(w.raw), 1.0);
    vec2 swollen = w.n * energy * uAmplitude * lift * held;
    vec2 inward = w.raw / r;
    s = p - swollen + inward * gravity * exp(-r / 900.0) * held;
    split = (swollen - inward * gravity * exp(-r / 240.0) * held) * uAberration;
  }
  // The progressive blur, read where the pixel is (waveBlurMask).
  float bu = w.d / (w.d > 0.0 ? uBlurAhead : uBlurBehind);
  float radius = energy * uBlur * exp(-bu * bu) * held;
  float tn = clamp(radius / max(uNear, 1e-3), 0.0, 1.0);
  tn = tn * tn * (3.0 - 2.0 * tn);
  float tf = clamp((radius - uNear) / max(uBlur - uNear, 1e-3), 0.0, 1.0);
  tf = tf * tf * (3.0 - 2.0 * tf);

  float cover = 1.0;
  if (uContent == 1 && uF[17] > 0.5) cover = smoothstep(-coverZone, coverZone, w.d);
  if (uContent == 0) cover = 0.0;

  // How much of this pixel the canvas owns. All of it when opaque; over a
  // page, only what the wave changes: where the lens moves, splits or blurs
  // the screen, and where the revealed screen has taken over from the
  // content the page is still showing. Each reaches 1 well before its
  // effect can be seen, so the hand-over to the page has no seam.
  float own = uFloor;
  if (own < 1.0) {
    float moved = max(smoothstep(0.03, 0.4, length(s - p)), smoothstep(0.03, 0.4, length(split)));
    own = max(own, max(moved, smoothstep(0.0, 0.6, radius)));
    // (Ours, for a whole page: behind the front the page itself is the revealed screen already, so
    // the canvas lets go of it uRelease points behind the front. 0: it keeps all of it, as the package does.)
    float kept = uRelease > 0.0 ? smoothstep(-uRelease - 40.0, -uRelease, w.d) : 1.0;
    if (uSame == 0 && uContent == 1) own = max(own, (1.0 - smoothstep(0.9, 1.0, cover)) * kept);
  }

  vec3 col = vec3(0.0);
  if (own > 0.0) {
    if (uSame == 1) {
      col = lensed(0, s, split, tn, tf);
    } else {
      bool showRevealed = uRevealed == 1 && w.d <= coverZone + 6.0 && cover < 1.0;
      if (showRevealed) col = lensed(1, s, split, tn, tf);
      if (cover > 0.0) col = mix(col, lensed(0, s, split, tn, tf), cover);
    }
  }

  // \u2500\u2500\u2500 The colour (waveBand) \u2500\u2500\u2500
  float d = w.d, time = uF[5], glow = uF[11], rim = uF[13];
  vec2 c = p - uSize * 0.5;
  float inset = max(-edgeSDF(c, uSize * 0.5, uCorner), 0.0);
  bool nearEdge = rim > 0.0 && inset < max(uRimWidth * 2.2 * (1.0 + 1.9 * uUneven), uHairW * 0.5 + 0.75);
  if (glow <= 0.0 && !nearEdge) {
    outColor = vec4((col + dither(gl_FragCoord.xy) / 255.0) * own, own);
    return;
  }
  bool ring = uF[15] > 0.5;
  float turn = atan(w.q.y, w.q.x);
  float along = w.q.x * 0.0068;
  float lobes = ring
    ? 0.5 + 0.5 * sin(2.0 * turn + time * 1.4) * cos(turn - time * 0.7 + 1.2)
    : 0.5 + 0.5 * sin(along * 1.3 + time * 1.4) * cos(along * 0.6 - time * 0.7 + 1.2);
  float bandA = 0.0;
  if (glow > 0.0 && d < uLead) {
    if (d >= 0.0) {
      float k = 1.0 - d / uLead;
      bandA = k * k * k * (k * (k * 6.0 - 15.0) + 10.0);
    } else {
      bandA = pow(1.0 - clamp(-d / (uTail * mix(0.6, 1.3, lobes)), 0.0, 1.0), 2.3);
    }
    bandA *= glow * uStrength * mix(0.6, 1.0, exp(-inset / 140.0)) * held;
  }
  float aroundA = atan(c.y / uSize.y, c.x / uSize.x);
  float rimA = 0.0;
  float hairA = 0.0;
  float shimmer = 0.5;
  if (nearEdge) {
    vec2 edge = perimeterAt(c, uSize * 0.5, uCorner);
    float thickness = 1.0;
    if (uUneven > 0.0) thickness = max(1.0 + (rimThickness(edge.x, edge.y) - 1.0) * uUneven, 0.04);
    float hk = inset / (uRimWidth * thickness);
    float hug = exp(-hk * hk);
    float reached = 1.0 - smoothstep(-uLead * 0.7, uLead * 0.5, d);
    float kept = smoothstep(-uRimSoftness, uRimSoftness, d + (uF[3] - uF[12]) / w.g);
    shimmer = 0.5 + 0.5 * sin(time * 3.4 - edge.x / edge.y * 4.0 * PI);
    rimA = hug * reached * kept * rim * mix(1.0, 0.7 + 0.3 * shimmer, uPulse);
    if (uHairW > 0.0) {
      float line = 1.0 - smoothstep(uHairW * 0.5, uHairW * 0.5 + 0.75, inset);
      float hairKept = smoothstep(-uRimSoftness, uRimSoftness, d + (uF[3] - uF[18]) / w.g);
      hairA = line * reached * hairKept * rim * uHairO
        * mix(0.5, 1.0, smoothstep(0.1, 1.5, thickness))
        * mix(1.0, 0.55 + 0.45 * shimmer, uPulse);
    }
  }
  float a = 1.0 - (1.0 - bandA) * (1.0 - rimA);
  float total = 1.0 - (1.0 - a) * (1.0 - hairA);
  if (total <= 0.0005) {
    outColor = vec4((col + dither(gl_FragCoord.xy) / 255.0) * own, own);
    return;
  }
  float flow = 0.62 + (ring ? turn / (2.0 * PI) : along * 0.2) + time * 0.13 + d * 0.0015 + (ring ? 0.0 : 0.05 * sin(w.q.y * 0.009 + time));
  vec3 lab = paletteAt(flow);
  lab = mix(lab, uAhead, 0.5 * exp(-pow(abs((d - 30.0) / 50.0), 2.0)));
  lab = mix(lab, uBehind, 0.5 * exp(-pow(abs((d + 84.0) / 72.0), 2.0)));
  lab.yz *= 1.22;
  // the near-white core just behind the front: a glow on a dark screen, a milky ring on a light one
  lab = mix(lab, vec3(0.99, 0.0, 0.0), 0.7 * (1.0 - uLight) * exp(-pow(abs((d + 8.0) / 26.0), 2.0)));
  vec3 rimLab = paletteAt(aroundA / (2.0 * PI) + time * (0.12 + 0.25 * uPulse) + inset * 0.0012);
  rimLab.yz *= 1.1;
  lab = mix(lab, rimLab, rimA / (rimA + bandA + 1e-4));
  vec3 rgb = oklabToSRGB(lab);
  if (hairA > 0.0) {
    // the edge line leans to white on a dark surface, to near-black on a light one
    vec3 hair = mix(oklabToSRGB(rimLab), mix(vec3(1.0), vec3(0.05), uLight), uHairWhite * (0.5 + 0.5 * shimmer));
    rgb = (rgb * a * (1.0 - hairA) + hair * hairA) / total;
  }
  float noise = dither(gl_FragCoord.xy) * 2.0 / 255.0;
  // The colour over the screens, as the band view over the transition \u2014
  // premultiplied, so it lies as well over the page where the canvas is clear.
  float over = clamp(total + noise, 0.0, 1.0);
  outColor = vec4(col * own * (1.0 - over) + clamp(rgb + noise, 0.0, 1.0) * over, 1.0 - (1.0 - own) * (1.0 - over));
}`,So=`#version 300 es
in vec3 aDot;
uniform vec2 uSize;
uniform float uPoint;
out float vA;
void main() {
  vec2 clip = vec2(aDot.x / uSize.x * 2.0 - 1.0, 1.0 - aDot.y / uSize.y * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
  gl_PointSize = uPoint;
  vA = aDot.z;
}`,Ro=`#version 300 es
precision highp float;
in float vA;
uniform float uScale;
uniform float uPoint;
uniform float uLight;
out vec4 outColor;
void main() {
  float a = fract(vA);
  float size = floor(vA) / 10.0;
  float r = length(gl_PointCoord - 0.5) * uPoint;
  float edge = size * uScale * 0.5;
  float cov = clamp(edge - r + 0.5, 0.0, 1.0);
  // white particles on a dark surface, near-black on a light one
  outColor = vec4(mix(vec3(1.0), vec3(0.05), uLight) * a * cov, a * cov);
}`;function cr(t,e,a){let i=t.createShader(e);if(t.shaderSource(i,a),t.compileShader(i),!t.getShaderParameter(i,t.COMPILE_STATUS))throw new Error(`${e===t.VERTEX_SHADER?"vertex":"fragment"} shader: ${t.isContextLost()?"context lost":t.getShaderInfoLog(i)}`);return i}function Hn(t,e,a){let i=t.createProgram();if(t.attachShader(i,cr(t,t.VERTEX_SHADER,e)),t.attachShader(i,cr(t,t.FRAGMENT_SHADER,a)),t.bindAttribLocation(i,0,"aPos"),t.bindAttribLocation(i,0,"aDot"),t.linkProgram(i),!t.getProgramParameter(i,t.LINK_STATUS))throw new Error(t.getProgramInfoLog(i)||"link");let r=new Map;return{p:i,loc:d=>(r.has(d)||r.set(d,t.getUniformLocation(i,d)),r.get(d))}}var Eo=["uC0","uC1","uC2","uR0","uR1","uR2"],Qt=7;function hr(t){let e=t;return{w:e.naturalWidth||e.videoWidth||e.displayWidth||e.width||1,h:e.naturalHeight||e.videoHeight||e.displayHeight||e.height||1}}var qn=class{constructor(e,a={}){this.canvas=e;this.alpha=!!a.alpha;let i=e.getContext("webgl2",{antialias:!1,premultipliedAlpha:!0,alpha:this.alpha,depth:!1,stencil:!1,preserveDrawingBuffer:!1});if(this.ok=!!i,this.gl=i,!i){this.quad=this.dots=null,this.main=this.blur=this.copy=this.dot=null;return}this.main=Hn(i,pa,Mo),this.blur=Hn(i,pa,vo),this.copy=Hn(i,pa,yo),this.dot=Hn(i,So,Ro),this.quad=i.createBuffer(),i.bindBuffer(i.ARRAY_BUFFER,this.quad),i.bufferData(i.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),i.STATIC_DRAW),this.dots=i.createBuffer()}canvas;gl;quad;dots;main;blur;copy;dot;screens={content:null,revealed:null};blank=null;sizePt={w:1,h:1};farBlur=-1;field=new Float32Array(19);dotsSize=0;pal=new Float32Array(27);palKey=null;ahead=new Float32Array(3);behind=new Float32Array(3);alpha;ok;get lost(){return!this.ok||this.gl.isContextLost()}get maxTextureSize(){return this.ok?this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE):0}has(e){return!!this.screens[e]}texture(e,a,i,r=!1){let s=this.gl,d=s.createTexture();return s.bindTexture(s.TEXTURE_2D,d),s.pixelStorei(s.UNPACK_PREMULTIPLY_ALPHA_WEBGL,!1),i?s.texImage2D(s.TEXTURE_2D,0,s.RGBA,s.RGBA,s.UNSIGNED_BYTE,i):s.texImage2D(s.TEXTURE_2D,0,s.RGBA,e,a,0,s.RGBA,s.UNSIGNED_BYTE,null),s.texParameteri(s.TEXTURE_2D,s.TEXTURE_MIN_FILTER,r?s.LINEAR_MIPMAP_LINEAR:s.LINEAR),s.texParameteri(s.TEXTURE_2D,s.TEXTURE_MAG_FILTER,s.LINEAR),s.texParameteri(s.TEXTURE_2D,s.TEXTURE_WRAP_S,s.CLAMP_TO_EDGE),s.texParameteri(s.TEXTURE_2D,s.TEXTURE_WRAP_T,s.CLAMP_TO_EDGE),r&&s.generateMipmap(s.TEXTURE_2D),d}target(e,a){let i=this.gl,r=this.texture(e,a),s=i.createFramebuffer();return i.bindFramebuffer(i.FRAMEBUFFER,s),i.framebufferTexture2D(i.FRAMEBUFFER,i.COLOR_ATTACHMENT0,i.TEXTURE_2D,r,0),{tex:r,fb:s,w:e,h:a}}drop(e){e&&(this.gl.deleteTexture(e.tex),this.gl.deleteFramebuffer(e.fb))}quadDraw(e){let a=this.gl;a.useProgram(e.p),a.bindBuffer(a.ARRAY_BUFFER,this.quad),a.enableVertexAttribArray(0),a.vertexAttribPointer(0,2,a.FLOAT,!1,0,0),a.drawArrays(a.TRIANGLE_STRIP,0,4)}blurred(e,a,i,r,s){let d=this.gl,l=a/this.sizePt.w,c=r*l,h=Math.max(1,Math.round(c/5)),w=Math.max(1,Math.round(a/h)),m=Math.max(1,Math.round(i/h)),v=s;(!v||v.w!==w||v.h!==m)&&(this.drop(v),v=this.target(w,m));let S=this.scratch(w,m);d.viewport(0,0,w,m),d.bindFramebuffer(d.FRAMEBUFFER,v.fb),d.activeTexture(d.TEXTURE0),d.bindTexture(d.TEXTURE_2D,e),d.useProgram(this.copy.p),d.uniform1i(this.copy.loc("uTex"),0),d.uniform1f(this.copy.loc("uLod"),Math.log2(h)),this.quadDraw(this.copy);let A=c/h;return d.useProgram(this.blur.p),d.uniform1i(this.blur.loc("uTex"),0),d.uniform1f(this.blur.loc("uSigma"),Math.max(A,.01)),d.bindFramebuffer(d.FRAMEBUFFER,S.fb),d.bindTexture(d.TEXTURE_2D,v.tex),d.uniform2f(this.blur.loc("uStep"),1/w,0),this.quadDraw(this.blur),d.bindFramebuffer(d.FRAMEBUFFER,v.fb),d.bindTexture(d.TEXTURE_2D,S.tex),d.uniform2f(this.blur.loc("uStep"),0,1/m),this.quadDraw(this.blur),d.bindFramebuffer(d.FRAMEBUFFER,null),v}scratches=new Map;scratch(e,a){let i=`${e}x${a}`,r=this.scratches.get(i);return r||(r=this.target(e,a),this.scratches.set(i,r)),r}setScreen(e,a,i,r,s="content"){if(!this.ok)return;let d=this.gl,{w:l,h:c}=hr(e);this.sizePt.w=a,this.sizePt.h=i;let h=this.screens[s];h&&(h.w!==l||h.h!==c)&&(this.dropScreen(h),h=null),h?(d.bindTexture(d.TEXTURE_2D,h.sharp),d.pixelStorei(d.UNPACK_PREMULTIPLY_ALPHA_WEBGL,!1),d.texImage2D(d.TEXTURE_2D,0,d.RGBA,d.RGBA,d.UNSIGNED_BYTE,e),d.generateMipmap(d.TEXTURE_2D)):h={sharp:this.texture(l,c,e,!0),near:null,far:null,w:l,h:c},h.near=this.blurred(h.sharp,h.w,h.h,Qt,h.near),h.far=this.blurred(h.sharp,h.w,h.h,Math.max(r,Qt),h.far),this.screens[s]=h,this.farBlur=r}setSize(e,a){this.sizePt.w=Math.max(e,1),this.sizePt.h=Math.max(a,1)}clearScreen(e){this.ok&&(this.dropScreen(this.screens[e]),this.screens[e]=null)}dropScreen(e){e&&(this.gl.deleteTexture(e.sharp),this.drop(e.near),this.drop(e.far))}patchScreen(e,a,i,r){if(!this.ok)return;let s=this.screens[e];if(!s)return;let{w:d,h:l}=hr(a);if(i<0||r<0||i+d>s.w||r+l>s.h)return;let c=this.gl;c.bindTexture(c.TEXTURE_2D,s.sharp),c.pixelStorei(c.UNPACK_PREMULTIPLY_ALPHA_WEBGL,!1),c.texSubImage2D(c.TEXTURE_2D,0,i,r,c.RGBA,c.UNSIGNED_BYTE,a),c.generateMipmap(c.TEXTURE_2D)}reblur(e){if(!this.ok)return;let a=this.screens[e];a&&(a.near=this.blurred(a.sharp,a.w,a.h,Qt,a.near),a.far=this.blurred(a.sharp,a.w,a.h,Math.max(this.farBlur,Qt),a.far))}setBlur(e){if(!(!this.ok||e===this.farBlur)){this.farBlur=e;for(let a of[this.screens.content,this.screens.revealed])a&&(a.far=this.blurred(a.sharp,a.w,a.h,Math.max(e,Qt),a.far))}}clear(){if(!this.ok)return;let e=this.gl;e.bindFramebuffer(e.FRAMEBUFFER,null),e.viewport(0,0,this.canvas.width,this.canvas.height),e.clearColor(0,0,0,0),e.clear(e.COLOR_BUFFER_BIT)}blankTexture(){if(!this.blank){let e=this.gl;this.blank=e.createTexture(),e.bindTexture(e.TEXTURE_2D,this.blank),e.texImage2D(e.TEXTURE_2D,0,e.RGBA,1,1,0,e.RGBA,e.UNSIGNED_BYTE,new Uint8Array(4)),e.texParameteri(e.TEXTURE_2D,e.TEXTURE_MIN_FILTER,e.NEAREST),e.texParameteri(e.TEXTURE_2D,e.TEXTURE_MAG_FILTER,e.NEAREST)}return this.blank}render(e,a,i,r,s={}){if(!this.ok)return;let d=this.screens.content;if(!d&&!this.alpha)return;if(!e&&this.alpha){this.clear();return}let l=s.same?d:this.screens.revealed??d,c=this.gl,h=this.canvas.width,w=this.canvas.height;c.bindFramebuffer(c.FRAMEBUFFER,null),c.viewport(0,0,h,w),c.disable(c.BLEND);let m=this.main;c.useProgram(m.p);let v=d?null:this.blankTexture();for(let f=0;f<6;f++){let T=f<3?d:l,k=T?f%3===0?T.sharp:f%3===1?T.near.tex:T.far.tex:v;c.activeTexture(c.TEXTURE0+f),c.bindTexture(c.TEXTURE_2D,k),c.uniform1i(m.loc(Eo[f]),f)}c.uniform2f(m.loc("uSize"),this.sizePt.w,this.sizePt.h),c.uniform2f(m.loc("uPx"),h,w);let S=!!e;if(c.uniform1i(m.loc("uLive"),S?1:0),!e){c.uniform1i(m.loc("uRevealed"),0),this.quadDraw(m);return}let A=d?Math.min(Math.max(s.gain??1,0),1):0,W=e.energy*A,G=e.gravity*A,C=this.field;C[0]=e.ox,C[1]=e.oy,C[2]=e.spine,C[3]=e.radius,C[4]=e.squash,C[5]=e.time,C[6]=W,C[7]=e.swell,C[8]=e.width,C[9]=e.height,C[10]=G,C[11]=e.glow,C[12]=e.clearRadius,C[13]=e.rim,C[14]=e.tilt,C[15]=e.ring?1:0,C[16]=e.hold,C[17]=e.launched?1:0,C[18]=e.hairClearRadius,c.uniform1fv(m.loc("uF"),C);let _=W>0;c.uniform1i(m.loc("uContent"),e.hasCleared?0:1),c.uniform1i(m.loc("uRevealed"),e.launched?1:0),c.uniform1i(m.loc("uLens"),_||G>0?1:0),c.uniform1i(m.loc("uSame"),s.same||l===d?1:0),c.uniform1i(m.loc("uRound"),s.round?1:0),c.uniform1f(m.loc("uFloor"),Math.min(Math.max(s.floor??(this.alpha?0:1),0),1)),c.uniform1f(m.loc("uRelease"),Math.max(s.release??0,0)),c.uniform1f(m.loc("uAmplitude"),a.amplitude),c.uniform1f(m.loc("uLensWidth"),a.lensWidth),c.uniform1f(m.loc("uAberration"),a.aberration),c.uniform1f(m.loc("uBlur"),_?Math.max(a.blur,Qt):0),c.uniform1f(m.loc("uBlurAhead"),a.blurAhead),c.uniform1f(m.loc("uBlurBehind"),a.blurBehind),c.uniform1f(m.loc("uNear"),Qt);let g=Math.min(a.palette.colors.length,9);if(this.palKey!==a.palette){this.palKey=a.palette;for(let f=0;f<g;f++)this.pal.set(Xn(a.palette.colors[f]),f*3);this.ahead.set(Xn(a.palette.ahead)),this.behind.set(Xn(a.palette.behind))}if(c.uniform3fv(m.loc("uPal"),this.pal),c.uniform1i(m.loc("uPalCount"),Math.max(g,1)),c.uniform3fv(m.loc("uAhead"),this.ahead),c.uniform3fv(m.loc("uBehind"),this.behind),c.uniform1f(m.loc("uLead"),a.lead),c.uniform1f(m.loc("uTail"),a.tail),c.uniform1f(m.loc("uStrength"),a.strength),c.uniform1f(m.loc("uRimWidth"),a.rimWidth),c.uniform1f(m.loc("uRimSoftness"),a.rimSoftness),c.uniform1f(m.loc("uCorner"),a.cornerRadius),c.uniform1f(m.loc("uUneven"),a.rimUnevenness),c.uniform1f(m.loc("uPulse"),a.rimPulse),c.uniform1f(m.loc("uHairW"),a.hairlineWidth),c.uniform1f(m.loc("uHairO"),a.hairlineOpacity),c.uniform1f(m.loc("uHairWhite"),a.hairlineWhite),c.uniform1f(m.loc("uLight"),s.light?1:0),c.uniform3fv(m.loc("uLumps"),i),this.quadDraw(m),r&&r.count>0){let f=this.dot;c.enable(c.BLEND),c.blendFunc(c.ONE,c.ONE_MINUS_SRC_ALPHA),c.useProgram(f.p),c.uniform2f(f.loc("uSize"),this.sizePt.w,this.sizePt.h);let T=h/this.sizePt.w;c.uniform1f(f.loc("uScale"),T),c.uniform1f(f.loc("uLight"),s.light?1:0),c.uniform1f(f.loc("uPoint"),Math.ceil((a.particleSize+1)*T)+2),c.bindBuffer(c.ARRAY_BUFFER,this.dots),this.dotsSize<r.data.length&&(c.bufferData(c.ARRAY_BUFFER,r.data.byteLength,c.DYNAMIC_DRAW),this.dotsSize=r.data.length),c.bufferSubData(c.ARRAY_BUFFER,0,r.data,0,r.count*3),c.enableVertexAttribArray(0),c.vertexAttribPointer(0,3,c.FLOAT,!1,0,0),c.drawArrays(c.POINTS,0,r.count),c.disable(c.BLEND)}}prime(e,a,i,r,s={}){if(!this.ok)return;let d=this.gl;d.enable(d.SCISSOR_TEST),d.scissor(0,0,1,1),this.render(e,a,i,r,s),d.disable(d.SCISSOR_TEST),this.clear()}dispose(){if(!this.ok)return;let e=this.gl;this.dropScreen(this.screens.content),this.dropScreen(this.screens.revealed),this.screens={content:null,revealed:null},this.blank&&e.deleteTexture(this.blank),this.blank=null;for(let a of this.scratches.values())this.drop(a);this.scratches.clear();for(let a of[this.main,this.blur,this.copy,this.dot])e.deleteProgram(a.p);e.deleteBuffer(this.quad),e.deleteBuffer(this.dots)}};var To=["top","bottom","left","right","center"],fr={look:"wave",wave:{},letGo:240,from:"top",colors:null,edge:0,tones:1,soft:0,dusk:0,wake:600,line:30,dots:.5,linger:.5,drag:.2,dragCurve:3,dragHaze:1,warm:3e3,gather:1500,hold:1.35,strike:1.8,sink:0,beat:0,snap:700,ripple:1,rippleRun:900,release:1200,run:1700,ramp:140,peek:.08,tight:15,curve:.4,alpha:1.1,brightness:1.8,dim:1.8,swell:.3,palette:{a:[.3868,.4775,.9051],b:[.3987,.2431,.0931],c:[.5,.5,.5],d:[.4333,.0268,.7671]}};var mr=200,Vn=["pointerdown","wheel","keydown"],ko=`
attribute vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }`,Lo=`
precision mediump float;
uniform vec2  uRes;
uniform float uTime;
uniform float uProgress;    // 0..1 along the travel
uniform float uAlpha;
uniform float uTight;
uniform vec2  uTravel;      // where the crest starts and ends, in screens from the side it leaves
uniform float uFrom;        // 0 top, 1 bottom, 2 left, 3 right, 4 a ring from uOrigin
uniform vec2  uOrigin;      // where the ring opens, in pixels from the top left corner
uniform float uEdge;        // how far in from the edges its colour is left, in pixels (0: none)
uniform float uWake;        // how long the wake behind the front is, in pixels (0: a crest)
uniform float uLine;        // how thick the pale line at the front is, in pixels
uniform float uDots;        // how many specks of light the wake carries, 0..1
uniform float uDpr;
uniform float uLinger;      // how far past an edge the front is when its colour has gone, in screens
uniform vec4  uUnder;       // what a ring comes out from under: its centre and half size, in pixels (no size: nothing)
uniform float uUnderR;      // its corner radius, in pixels
uniform float uUnderA;      // 0..1, how much of it is still kept clear of the band
uniform float uDusk;        // 0..1, how much the page away from uOrigin darkens (while it leans in)
uniform float uTones;       // how far the colours run across the band and along it
uniform float uStops;       // 1: four colours of its own, 0: the palette
uniform vec3  uC0;
uniform vec3  uC1;
uniform vec3  uC2;
uniform vec3  uC3;
uniform float uHue;
uniform float uBrightness;
uniform float uSwell;
uniform float uCurve;       // how far the ends trail the middle, in screen heights
uniform float uCenter;      // where the curve centres, 0..1 across
uniform vec3  uPalA;
uniform vec3  uPalB;
uniform vec3  uPalC;
uniform vec3  uPalD;

#define PI 3.14159265359

vec3 pal(float t) {
  if (uStops < 0.5) return uPalA + uPalB * cos(2.0 * PI * (uPalC * t + uPalD));
  // Four colours in a ring, each run into the next.
  float f = fract(t) * 4.0;
  float k = smoothstep(0.0, 1.0, fract(f));
  if (f < 1.0) return mix(uC0, uC1, k);
  if (f < 2.0) return mix(uC1, uC2, k);
  if (f < 3.0) return mix(uC2, uC3, k);
  return mix(uC3, uC0, k);
}

// The page under the band darkens a little while it leans in, least at the point it leans towards.
vec4 dusked(vec4 c) {
  if (uDusk <= 0.0) return c;
  vec2 at = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  float near = exp(-distance(at, uOrigin) / (0.45 * min(uRes.x, uRes.y)));
  return vec4(c.rgb, c.a + (1.0 - c.a) * uDusk * (1.0 - near));
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 s = vec2(uv.x, 1.0 - uv.y);   // from the top left corner
  // What a ring comes out from under is left clear: the band is drawn around it, not over it.
  float clear = 1.0;
  if (uUnder.z > 0.0) {
    vec2 q = abs(s * uRes - uUnder.xy) - uUnder.zw + uUnderR;
    float edge = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uUnderR;
    clear = mix(1.0, smoothstep(-0.5 * uDpr, 0.5 * uDpr, edge), uUnderA);
  }
  float pos = uTravel.x + uProgress * (uTravel.y - uTravel.x);
  float cross = s.x;
  float unit = uRes.y;   // what d is measured in, in pixels
  float d;
  if (uFrom > 3.5) {
    // A ring: how far out from where it opened, in screen heights.
    d = distance(s * uRes, uOrigin) / uRes.y - pos;
  } else {
    // A band: away from the side it leaves, down the screen from the top.
    bool sideways = uFrom > 1.5;
    float axis = sideways ? s.x : s.y;
    if (sideways) cross = s.y;
    if (mod(uFrom, 2.0) > 0.5) axis = 1.0 - axis;
    float shape = sideways ? uRes.x / uRes.y : uRes.y / uRes.x;
    if (sideways) unit = uRes.x;

    // The ends trail the middle on a parabola.
    float c = (cross - uCenter) / 0.5;
    float cc = clamp(c, -1.0, 1.0);
    d = axis - pos + uCurve * cc * cc;
    // Measured square to the band, not along its travel: its slanted ends would come out thinner.
    // Past the end of the curve (a band centred on something near a side of the screen runs
    // straight from there on) the measure is let go over a quarter of the screen, not at once:
    // the band would change its width along a line.
    float bend = 2.0 * uCurve * cc / 0.5 * (1.0 - smoothstep(1.0, 1.5, abs(c))) * shape;
    d /= sqrt(1.0 + bend * bend);
  }
  if (uWake > 0.5 && uStops > 0.5) {
    // A front with a wake. From the front back: a pale line, the light colour, the vivid one,
    // then the deep one thinning out; ahead of it, a faint dark haze.
    float far = d * unit;
    vec2 at = s * uRes;
    float turn = uFrom > 3.5 ? atan(at.y - uOrigin.y, at.x - uOrigin.x) / (2.0 * PI) : cross;
    float uneven = 1.0 + uTones * (sin(turn * 2.0 * PI * 3.0 + uTime * 0.6) * 0.18 + sin(turn * 2.0 * PI * 7.0 - uTime * 0.4) * 0.08);
    float b = max(-far, 0.0) / (uWake * uneven);
    float a = max(far, 0.0) / (uWake * 0.3);
    vec3 wakeCol = b < 0.07 ? mix(uC3, uC2, b / 0.07) : b < 0.22 ? mix(uC2, uC1, (b - 0.07) / 0.15) : mix(uC1, uC0, clamp((b - 0.22) / 0.4, 0.0, 1.0));
    float wakeA = step(far, 0.0) * min(0.9 * exp(-b * 4.5) + 0.35 * (1.0 - smoothstep(0.35, 1.0, b)), 1.0);
    float hazeA = step(0.0, far) * 0.45 * exp(-a * a * 1.6);
    vec3 rgb = uC0 * 0.45 * hazeA + wakeCol * wakeA;
    float alpha = hazeA + wakeA;

    // Specks of light in the wake, each in a cell of its own, coming and going.
    vec2 cell = floor(at / (16.0 * uDpr));
    float h = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
    vec2 spot = (cell + 0.2 + 0.6 * vec2(fract(h * 17.0), fract(h * 71.0))) * 16.0 * uDpr;
    float speck = step(1.0 - uDots * 0.35, h) * (1.0 - smoothstep(0.5 * uDpr, 1.5 * uDpr, distance(at, spot)));
    speck *= (0.5 + 0.5 * sin(uTime * 3.0 + h * 40.0)) * step(far, 0.0) * (1.0 - smoothstep(0.1, 1.0, b));
    rgb = rgb * (1.0 - speck) + vec3(speck);
    alpha = alpha * (1.0 - speck) + speck;

    // The colour it leaves on the edges of the screen: pale as it arrives, then vivid, then deep, then gone.
    float behindIt = max(-d, 0.0);
    float inset = min(min(at.x, uRes.x - at.x), min(at.y, uRes.y - at.y)) / max(uEdge, 1.0);
    float age = clamp(behindIt / uLinger, 0.0, 1.0);
    vec3 rimCol = age < 0.12 ? mix(uC3, uC2, age / 0.12) : age < 0.4 ? mix(uC2, uC1, (age - 0.12) / 0.28) : mix(uC1, uC0, (age - 0.4) / 0.6);
    rimCol = mix(rimCol, uC0, clamp(inset * 0.6, 0.0, 1.0));
    float rimA = exp(-inset * inset) * smoothstep(0.0, 0.04, behindIt) * (1.0 - smoothstep(0.55, 1.0, age)) * step(0.5, uEdge);
    rgb = rgb * (1.0 - rimA) + rimCol * rimA;
    alpha = alpha * (1.0 - rimA) + rimA;

    // The line at the front, over all of it.
    float line = 0.85 * exp(-far * far / (uLine * uLine));
    rgb = rgb * (1.0 - line) + mix(uC3, vec3(1.0), 0.6) * line;
    alpha = alpha * (1.0 - line) + line;

    float k = min(uAlpha, 1.0);
    gl_FragColor = dusked(vec4(rgb * uBrightness * k, alpha * k) * clear);
    return;
  }

  float band = exp(-d * d * uTight);

  // The slope of the crest, as if it stood up from the page: the colours turn with it.
  float slope = -2.0 * d * uTight * band;
  vec3 N = normalize(vec3(0.0, -slope * 0.18, 1.0));

  // A short, faint wake behind the crest, and a halo while it is mid-screen.
  float behind = max(-d, 0.0);
  float trail = smoothstep(0.0, 0.08, behind) * (1.0 - smoothstep(0.12, 0.65, behind)) * 0.10;
  float halo = exp(-d * d * 2.5) * 0.05 * 4.0 * uProgress * (1.0 - uProgress);
  // The colour it leaves on the edges of the screen, where it has passed.
  vec2 px = s * uRes;
  float inset = min(min(px.x, uRes.x - px.x), min(px.y, uRes.y - px.y)) / max(uEdge, 1.0);
  float rim = exp(-inset * inset) * smoothstep(0.0, 0.12, behind) * step(0.5, uEdge);
  float intensity = clamp(max(band, trail) + halo * (1.0 - band) + rim, 0.0, 1.0);

  float ripple = sin(cross * 12.0 + uv.y * 3.0 + uTime * 0.40) * 0.015;
  float t = N.y * 0.08 + uv.y * 0.90 + cross * 0.16 + ripple + uHue + uTime * 0.04;
  // Several tones at once: the colours run across the band, front to back, and drift along it.
  float along = uFrom > 3.5 ? atan(s.y * uRes.y - uOrigin.y, s.x * uRes.x - uOrigin.x) / (2.0 * PI) : cross;
  t += uTones * (d * 2.4 + sin(along * 2.0 * PI * 2.0 + uTime * 0.30) * 0.14 + sin(along * 2.0 * PI * 5.0 - uTime * 0.22) * 0.06);
  // Neighbouring hues run into one another instead of standing in lanes (less so with tones on: they would run into one).
  float near = mix(0.18, 0.05, clamp(uTones, 0.0, 1.0));
  vec3 col = (pal(t) * 0.50 + pal(t - near) * 0.25 + pal(t + near) * 0.25) * uBrightness;

  vec3 H = normalize(normalize(vec3(0.35, 0.55, 0.9)) + vec3(0.0, 0.0, 1.0));
  float fresnel = pow(1.0 - clamp(N.z, 0.0, 1.0), 3.0);
  float spec = pow(clamp(dot(N, H), 0.0, 1.0), 80.0);

  // Weaker as it comes on and as it leaves the screen.
  float entry = mix(0.2, 1.0, 4.0 * uProgress * (1.0 - uProgress));
  float bodyA = intensity * uAlpha * entry;
  float high = band * uAlpha * entry * uSwell;
  vec3 emit = (col * fresnel * 0.55 + vec3(spec) * 1.1) * high;
  gl_FragColor = dusked(vec4(col * bodyA + emit, min(bodyA + (fresnel * 0.4 + spec * 0.9) * high, 1.0)) * clear);
}`,mn;function Co(){if(mn!==void 0)return mn;mn=null;let t=document.createElement("canvas"),e=t.getContext("webgl",{alpha:!0,antialias:!1,premultipliedAlpha:!0,depth:!1,stencil:!1});if(!e)return null;let a=(c,h)=>{let w=e.createShader(c);return w?(e.shaderSource(w,h),e.compileShader(w),w):null},i=a(e.VERTEX_SHADER,ko),r=a(e.FRAGMENT_SHADER,Lo),s=e.createProgram();if(!i||!r||!s)return null;if(e.attachShader(s,i),e.attachShader(s,r),e.linkProgram(s),!e.getProgramParameter(s,e.LINK_STATUS))return console.warn("[sweep] the band shader failed to compile",e.getShaderInfoLog(r)),null;e.useProgram(s),e.bindBuffer(e.ARRAY_BUFFER,e.createBuffer()),e.bufferData(e.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),e.STATIC_DRAW);let d=e.getAttribLocation(s,"a");e.enableVertexAttribArray(d),e.vertexAttribPointer(d,2,e.FLOAT,!1,0,0);let l={};for(let c of["uRes","uTime","uProgress","uAlpha","uTight","uTravel","uHue","uBrightness","uSwell","uCurve","uCenter","uFrom","uOrigin","uEdge","uWake","uLine","uDots","uDpr","uLinger","uUnder","uUnderR","uUnderA","uDusk","uTones","uStops","uC0","uC1","uC2","uC3","uPalA","uPalB","uPalC","uPalD"])l[c]=e.getUniformLocation(s,c);return t.setAttribute("aria-hidden","true"),t.setAttribute("data-glass-skip",""),t.setAttribute("data-sweep-band",""),t.addEventListener("webglcontextlost",()=>{t.remove(),mn=void 0}),mn={canvas:t,gl:e,at:l,hue:Math.random()*.4,born:performance.now()},mn}function Yn(t){let e=document.createTreeWalker(document.documentElement,NodeFilter.SHOW_ELEMENT),a=e.nextNode();for(;a;){let i=!0;if(!t.has(a)&&!a.hasAttribute("data-glass-gather")&&!a.hasAttribute("data-sweep-band")){let r=getComputedStyle(a),s=r.getPropertyValue("view-transition-name");s&&s!=="none"&&(a.setAttribute("data-sweep-unnamed",""),t.add(a)),i=r.display!=="none"}a=i?e.nextNode():Ao(e)}}function Ao(t){do if(t.nextSibling())return t.currentNode;while(t.parentNode());return null}function pr(t){for(let e of t)e.removeAttribute("data-sweep-unnamed");t.clear()}var Ln,Po=393*852,Fo=9e6,Bo={anticipation:0,pull:0,inhale:0,gatherGlow:0,gatherDots:0};function Do(){if(Ln!==void 0)return Ln;Ln=null;let t=document.createElement("canvas"),e=new qn(t,{alpha:!0});if(!e.ok)return null;t.setAttribute("aria-hidden","true"),t.setAttribute("data-glass-skip",""),t.setAttribute("data-sweep-band","");let a=()=>{let r=document.createElement("canvas");return r.setAttribute("aria-hidden","true"),r.setAttribute("data-glass-skip",""),r.setAttribute("data-sweep-pic",""),r},i={canvas:t,renderer:e,pictures:[a(),a()],cut:null};t.addEventListener("webglcontextlost",()=>{t.remove();for(let r of i.pictures)r.remove();Ln=void 0});try{if(typeof CSSStyleSheet=="function"&&"adoptedStyleSheets"in document){let r=new CSSStyleSheet;r.insertRule("html[data-sweep]::view-transition-old(root) {}",0),r.insertRule("html[data-sweep]::view-transition-new(sweep-lean) {}",1),document.adoptedStyleSheets=[...document.adoptedStyleSheets,r],i.cut=[r.cssRules[0],r.cssRules[1]]}}catch{}return Ln=i,i}var Go=t=>{let[e,a,i]=br(t);return[e*255,a*255,i*255]},$n=(t,e,a)=>[t[0]+(e[0]-t[0])*a,t[1]+(e[1]-t[1])*a,t[2]+(e[2]-t[2])*a];function _o(t,e){if(t){let[i,r,s,d]=[0,1,2,3].map(l=>Go(t[l%t.length]));return{colors:[r,s,i,d,r,$n(s,d,.5),$n(r,i,.5)],ahead:d,behind:i}}let a=i=>[0,1,2].map(r=>F(e.a[r]+e.b[r]*Math.cos(2*Math.PI*(e.c[r]*i+e.d[r])))*255);return{colors:[0,1,2,3,4,5,6].map(i=>a(i/7)),ahead:$n(a(.2),[255,255,255],.45),behind:$n(a(.7),[0,0,0],.3)}}var en=null;function zo(t){if(!en){let s=document.createElement("canvas");s.width=s.height=1,en=s.getContext("2d",{willReadFrequently:!0})}if(!en)return!1;en.clearRect(0,0,1,1),en.fillStyle=t,en.fillRect(0,0,1,1);let[e,a,i]=en.getImageData(0,0,1,1).data,r=s=>(s/=255)<=.04045?s/12.92:Math.pow((s+.055)/1.055,2.4);return .2126*r(e)+.7152*r(a)+.0722*r(i)>.3}function Uo({point:t,keep:e,under:a,span:i,above:r,work:s,change:d,S:l,from:c,colors:h,taken:w,engine:m,w:v}){tn=!0;let S=e instanceof HTMLElement?e:null,A=S?.contains(document.activeElement)?document.activeElement:null;S&&(S.inert=!0);let W=()=>{!S||!S.inert||(S.inert=!1,A?.isConnected&&document.activeElement===document.body&&A.focus({preventScroll:!0}))},{canvas:G,renderer:C,pictures:_}=v,g=document.documentElement,f=innerWidth,T=innerHeight,k=w?.lean.canvas.isConnected?w:null,I=!k,D=k?k.lean:I?null:xr(t,i,e,r),V=k?.gather??0,j=k?.haze??0,se=vr(e,t,l.sink,V),Y=()=>l.beat>0?pn(l.beat):void 0,ae=c==="center",me=ae?"center":c==="left"||c==="right"?"horizontal":"vertical",Z=c==="right",q=c==="top",J=F(Math.sqrt(f*T/Po),.6,2.2),te=f/J,ee=T/J,N=rr(me),ve=N;for(let[z,le]of Object.entries({...ae&&!I?Bo:null,...l.wave}))typeof le=="number"&&Number.isFinite(le)&&(ve[z]=le);N.palette=_o(h,l.palette),N.cornerRadius=0,N.hairlineWidth/=Math.sqrt(J),N.particleSize/=Math.sqrt(J);let de=zo(Kt(document.body)),B=de?ar(N):N,ye=da(B),ke=lr(B),Le={data:new Float32Array(ke.length*3),count:0},H=ma(),we={x:0,y:0,a:0},re=ae&&a?.isConnected?a.getBoundingClientRect():null,$e=Z?f-t.x:t.x,Fe=q?T-t.y:t.y,U;if(ae)U=re&&re.width>0?{x:re.left,y:re.top,w:re.width,h:re.height}:{x:$e-29*J,y:Fe-29*J,w:58*J,h:58*J};else if(me==="horizontal"){let z=T-48*J;U={x:-20*J,y:(T-z)/2,w:40*J,h:z}}else{let z=f-48*J;U={x:(f-z)/2,y:T-20*J,w:z,h:40*J}}let Ke={x:U.x/J,y:U.y/J,w:U.w/J,h:U.h/J},Se=Math.min(2,devicePixelRatio||1,Math.sqrt(Fo/(f*T))),je=Math.max(1,Math.round(f*Se)),Re=Math.max(1,Math.round(T*Se)),Ue=z=>z.hasAttribute("data-glass-skip")||z===e,Xe=(z,le)=>{let oe=_[z];oe.isConnected||document.body.appendChild(oe),(oe.width!==je||oe.height!==Re)&&(oe.width=je,oe.height=Re);let Q=oe.getContext("2d");return Q?(Q.setTransform(Z?-Se:Se,0,0,q?-Se:Se,Z?je:0,q?Re:0),Q.globalAlpha=1,Q.fillStyle=Kt(document.body),Q.fillRect(0,0,f,T),Nn(Q,document.body,{origin:{left:0,top:0},region:{left:0,top:0,right:f,bottom:T},skip:Ue}),C.setScreen(oe,te,ee,B.blur,le),!0):!1};G.width=je,G.height=Re,G.style.width=`${f}px`,G.style.height=`${T}px`,G.style.transform=Z||q?`scale(${Z?-1:1}, ${q?-1:1})`:"",C.clear();let R=(z=0,le=0)=>{let oe=H.radius-fn;if(oe<=0)return"none";let Q=[],ne=(Te,dt)=>Q.push(`${(Te-z).toFixed(1)}px ${(dt-le).toFixed(1)}px`);for(let[Te,dt]of[[-.02,-.02],[1.02,-.02],[1.02,1.02],[-.02,1.02],[-.02,-.02]])ne(Te*f,dt*T);let ue=Math.cos(H.tilt),pe=Math.sin(H.tilt);for(let Te=0;Te<=56;Te++){let dt=Te/56*Math.PI*2,ft=((Math.cos(dt)>=0?H.spine:-H.spine)+oe*Math.cos(dt))/H.squash,bt=oe*Math.sin(dt),Dt=(H.ox+ue*ft-pe*bt)*J,lt=(H.oy+pe*ft+ue*bt)*J;ne(Z?f-Dt:Dt,q?T-lt:lt)}return`polygon(evenodd, ${Q.join(", ")})`},Mt=fn+B.swell+12,Ae="waiting",tt=performance.now(),Me=0,He=0,it=0,st=1,nt={gather:V,haze:j},at=!1,qe=null,Ie=null,be=new Set,xe=()=>{for(let z of v.cut??[])z.style.clipPath=""},Be=()=>{let z=!!qe&&!H.hasCleared;qe?.skipTransition(),D?.end(),D=null,W(),z&&at&&(at=!1,Xe(1,"content"))},Pt=z=>{Be(),z instanceof PointerEvent&&z.isPrimary&&z.button===0&&wr(z)},Oe=()=>{qe=null,Ie?.cancel(),Ie=null,xe();for(let z of Vn)removeEventListener(z,Pt,!0);g.removeAttribute("data-sweep"),pr(be),e?.removeAttribute("data-sweep-kept"),Ae==="run"&&Be()},Tt=()=>{it=performance.now(),st=nt.gather,Ae="run"},gt=z=>z.catch(()=>{}).then(()=>{Be(),at=!1,Xe(0,"content"),requestAnimationFrame(Tt)}),K=()=>{Ae="turn",D?.still(),Xe(0,"content"),document.body.appendChild(G),Yn(be),g.setAttribute("data-sweep",""),re&&e?.setAttribute("data-sweep-kept","");let z=Promise.resolve(),le=!1,oe=document.startViewTransition(async()=>{z=Promise.resolve().then(d),le=!await Promise.race([z.then(()=>!0,()=>!0),pn(mr).then(()=>!1)]),le||(at=Xe(1,"revealed"),Yn(be))});qe=oe,oe.finished.catch(()=>{}).then(Oe),oe.ready.then(()=>{if(le){oe.skipTransition(),gt(z);return}if(re)try{Ie=g.animate({opacity:[1,0]},{duration:1e3,fill:"both",easing:"linear",pseudoElement:"::view-transition-old(sweep-keep)"}),Ie.pause()}catch{}for(let Q of Vn)addEventListener(Q,Pt,{capture:!0,passive:!0});Tt()},()=>{gt(z)})},Ee=()=>{D?.end(),D=null,se.end(),qe?.skipTransition(),xe(),C.lost||C.clear(),G.remove(),tn=!1,W()};Promise.all([s,pn(I?0:l.gather)]).then(Y).then(()=>{Me=performance.now(),He=nt.gather,Ae="snap"},Ee);let De=re?Math.max(...[re.left,re.right].flatMap(z=>[re.top,re.bottom].map(le=>Math.hypot(z-(re.left+re.width/2),le-(re.top+re.height/2))))):0;return m.drive(()=>{if(!tn)return!1;let z=performance.now(),{gather:le,haze:oe}=nt;if(I&&Ae==="snap")return K(),!0;if(I&&Ae==="waiting")return!0;if(Ae==="waiting"||Ae==="snap"){let Q=F((z-tt)/(l.gather+l.beat));if(le=V+Math.max(0,l.hold-V)*Et(Q)*Q,oe=j,Ae==="snap"){let ne=Math.max(l.strike,He),ue=ne>0?l.snap*(1-He/ne):0,pe=ue>0?F((z-Me)/ue):1;if(le=He+(ne-He)*gr(pe),oe=j+(1-j)*Et(pe),pe>=1)return nt={gather:le,haze:oe},D?.lean(le,oe),se.to(le),K(),!0}}else if(Ae==="run"){if(C.lost)return Ee(),!1;let Q=z-it,ne=F(Q/(ye*1e3)),ue=Math.max(0,1-Math.max(0,Q-B.anticipation*1e3)/Math.max(1,l.letGo))**2;if(le=st*ue,oe=Math.min(1,st)*ue,ne>=1)return Ee(),!1;if(ir(ne,Ke,te,ee,B,null,H),qe){if(H.hasCleared)Be();else if(v.cut){v.cut[0].style.clipPath=R();let Te=D?.canvas.getBoundingClientRect();v.cut[1].style.clipPath=Te?R(Te.left,Te.top):""}Ie&&(Ie.currentTime=Et(F((H.radius*J-De-24)/(.3*T)))*1e3)}let pe=0;for(let Te of ke)ur(Te,H,Ke,B,we),!(we.a<=.002)&&(Le.data[pe*3]=we.x,Le.data[pe*3+1]=we.y,Le.data[pe*3+2]=Math.floor(Te.size*10)+Math.min(we.a,.999),pe++);Le.count=pe,C.setSize(te,ee),C.setBlur(B.blur),C.render(H,B,sr(ne*ye,te,ee,0,B.rimPulse),Le,{floor:0,gain:1,round:!0,same:!at,light:de,release:at?Mt:0})}return nt={gather:le,haze:oe},D?.lean(le,oe),se.to(le),!0}),!0}var Et=t=>t*t*(3-2*t),gr=t=>1-(1-t)**3,br=t=>{let e=t.replace("#",""),a=parseInt(e.length===3?e.replace(/./g,"$&$&"):e,16)||0;return[(a>>16)/255,(a>>8&255)/255,(a&255)/255]},pn=t=>new Promise(e=>setTimeout(e,t));function wr(t){let e=r=>{if(i(),r.target!==document.documentElement)return;let s=document.elementFromPoint(t.clientX,t.clientY);!(s instanceof HTMLElement)||s===document.documentElement||(r.stopImmediatePropagation(),s.closest("a[href], button, input, select, textarea, summary, [tabindex]")?.focus({preventScroll:!0}),s.click())},a=setTimeout(()=>i(),1500),i=()=>{clearTimeout(a),removeEventListener("click",e,!0)};addEventListener("click",e,!0)}function Oo({zone:t,along:e,lag:a,center:i,sideways:r,far:s}){let c=a+t,h=Math.ceil((c+t+1.5*e)/4),w=h*4,m=document.createElement("canvas");m.width=r?h:96,m.height=r?96:h;let v=m.getContext("2d");if(!v)return null;let S=v.createImageData(m.width,m.height);for(let G=0;G<96;G++){let C=F(((G+.5)/96-i)/.5,-1,1),_=c-a*C*C;for(let g=0;g<h;g++){let f=F(((g+.5)*4-_+t)/(2*t)),T=s?h-1-g:g;S.data[(r?G*m.width+T:T*m.width+G)*4+3]=Math.round(255*f*f*(3-2*f))}}v.putImageData(S,0,0);let A=m.toDataURL("image/png"),W=new Image;return W.src=A,W.decode?.().catch(()=>{}),{url:A,length:w,crest:c,read:W}}var tn=!1,No=()=>typeof document<"u"&&!document.hidden&&typeof document.startViewTransition=="function"&&!matchMedia("(prefers-reduced-motion: reduce)").matches,xr=(t,e,a,i)=>Qa(t,{span:e??Math.min(innerWidth,innerHeight),keep:a,soft:Io(a),above:i,skip:a&&(r=>r===a)}),Io=t=>{if(!t?.hasAttribute("data-sweep-keep"))return 0;let e=getComputedStyle(t);return Math.max(0,Math.min(parseFloat(e.paddingTop),parseFloat(e.paddingRight),parseFloat(e.paddingBottom),parseFloat(e.paddingLeft))||0)};function vr(t,e,a,i){let r=a>0&&t instanceof HTMLElement?t:null;if(!r)return{to:l=>{},end:()=>{}};let s=r.getBoundingClientRect(),d={origin:r.style.transformOrigin,transform:r.style.transform};return r.style.transformOrigin=`${e.x-s.left}px ${e.y-s.top}px`,{to:l=>{r.style.transform=`scale(${(1/(1+a*ot.pull*Math.max(0,l-i))).toFixed(4)})`},end:()=>{r.style.transformOrigin=d.origin,r.style.transform=d.transform}}}var dr=null;function yr({at:t,keep:e,under:a=e,span:i,above:r,tune:s,work:d,change:l,...c}){let h={...fr,...s},w=c.from??h.from,m=c.colors!==void 0?c.colors:h.colors,v=dr;dr=null;let S=No()&&!tn?jt():null,A=S&&h.look==="wave"?Do():null;if(S&&A)return Uo({point:t,keep:e,under:a,span:i,above:r,work:d,change:l,S:h,from:w,colors:m?.length?m:null,taken:v,engine:S,w:A});let W=S&&Co();if(!S||!W)return v?.lean.end(),!1;tn=!0;let G=e instanceof HTMLElement?e:null,C=G?.contains(document.activeElement)?document.activeElement:null;G&&(G.inert=!0);let{canvas:_,gl:g,at:f}=W,T=document.documentElement,k=innerWidth,I=innerHeight,D=Math.min(2,devicePixelRatio||1),V=v?.lean.canvas.isConnected?v:null,j=V?V.lean:xr(t,i,e,r),se=V?.gather??0,Y=V?.haze??0,ae=vr(e,t,h.sink,se),me=()=>h.beat>0?pn(h.beat):void 0,Z=m?.length?m:null,q=w==="center",J=w==="left"||w==="right",te=w==="bottom"||w==="right",ee=h.wake>0&&!!Z,N=Math.max(.2,h.linger),ve=ee?N:Math.max(.2,Math.sqrt(4.6/h.tight)),de=Math.hypot(Math.max(t.x,k-t.x),Math.max(t.y,I-t.y))/I,B=q?{start:0,end:de+ve}:{start:-.2,end:1+ve+h.curve},ye=F(J?t.y/I:t.x/k),ke=(K,Ee)=>{let De=te?1-Ee:Ee;return J?[De*k,K*I]:[K*k,De*I]},Le=(K,Ee=0,De=0)=>{let z=B.start+(B.end-B.start)*K,le=[],oe=(Q,ne)=>le.push(`${(Q-Ee).toFixed(1)}px ${(ne-De).toFixed(1)}px`);if(q){let Q=[[-.02,-.02],[1.02,-.02],[1.02,1.02],[-.02,1.02],[-.02,-.02]];for(let[ne,ue]of Q)oe(ne*k,ue*I);for(let ne=0;ne<=48;ne++){let ue=ne/48*Math.PI*2;oe(t.x+Math.cos(ue)*z*I,t.y+Math.sin(ue)*z*I)}return`polygon(evenodd, ${le.join(", ")})`}for(let Q=0;Q<=32;Q++){let ne=-.02+1.04*Q/32,ue=F((ne-ye)/.5,-1,1);oe(...ke(ne,z-h.curve*ue*ue))}return oe(...ke(1.02,z+3)),oe(...ke(-.02,z+3)),`polygon(${le.join(", ")})`},H=J?k:I,we=q?0:Math.max(0,h.soft)*.5*H/Math.sqrt(h.tight),re=we>0?Oo({zone:we,along:H,lag:h.curve*H,center:ye,sideways:J,far:te}):null,$e=((q?de:1+h.curve+we/H)-B.start)/(B.end-B.start);_.width=Math.round(k*D),_.height=Math.round(I*D),_.style.width=`${k}px`,_.style.height=`${I}px`,g.viewport(0,0,_.width,_.height),g.uniform2f(f.uRes,_.width,_.height),g.uniform1f(f.uTight,h.tight),g.uniform2f(f.uTravel,B.start,B.end),g.uniform1f(f.uHue,W.hue),g.uniform1f(f.uBrightness,T.getAttribute("data-theme")==="dark"?h.dim:h.brightness),g.uniform1f(f.uSwell,h.swell),g.uniform1f(f.uCurve,h.curve),g.uniform1f(f.uCenter,ye),g.uniform1f(f.uFrom,To.indexOf(w)),g.uniform2f(f.uOrigin,t.x*D,t.y*D),g.uniform1f(f.uEdge,h.edge*D),g.uniform1f(f.uTones,h.tones),g.uniform1f(f.uWake,h.wake*D),g.uniform1f(f.uLine,Math.max(.5,h.line)*D),g.uniform1f(f.uDots,h.dots),g.uniform1f(f.uDpr,D),g.uniform1f(f.uLinger,N);let Fe=q&&a?a.getBoundingClientRect():null,U=()=>{let K=a?.isConnected?a.getBoundingClientRect():null;if(!a||!K||K.width<=0)return;let Ee=Math.min(K.width/2,K.height/2,parseFloat(getComputedStyle(a).borderTopLeftRadius)||0);g.uniform4f(f.uUnder,(K.left+K.width/2)*D,(K.top+K.height/2)*D,K.width/2*D,K.height/2*D),g.uniform1f(f.uUnderR,Ee*D)};g.uniform4f(f.uUnder,0,0,0,0),Fe&&U();let Ke=Fe?Math.max(Math.hypot(Fe.left-t.x,Fe.top-t.y),Math.hypot(Fe.right-t.x,Fe.top-t.y),Math.hypot(Fe.left-t.x,Fe.bottom-t.y),Math.hypot(Fe.right-t.x,Fe.bottom-t.y)):0,Se=[(Ke+24)/(B.end*I),(Ke+24)/(B.end*I)+.3/B.end].map(K=>F(K,0,.98)),je=K=>1-Et(F((K-Se[0])/Math.max(.001,Se[1]-Se[0])));if(g.uniform1f(f.uStops,Z?1:0),Z)for(let K=0;K<4;K++)g.uniform3f(f[`uC${K}`],...br(Z[K%Z.length]));let{a:Re,b:Ue,c:Xe,d:R}=h.palette;g.uniform3f(f.uPalA,Re[0],Re[1],Re[2]),g.uniform3f(f.uPalB,Ue[0],Ue[1],Ue[2]),g.uniform3f(f.uPalC,Xe[0],Xe[1],Xe[2]),g.uniform3f(f.uPalD,R[0],R[1],R[2]),g.clearColor(0,0,0,0),g.clear(g.COLOR_BUFFER_BIT),document.body.appendChild(_);let Mt=h.hold>=h.strike,Ae="waiting",tt=performance.now(),Me=0,He=0,it=0,st=1,nt=1,at={gather:se,haze:Y,progress:0,strength:0},qe=null,Ie=[],be=new Set,xe=()=>{qe?.skipTransition(),j?.end(),j=null},Be=K=>{xe(),K instanceof PointerEvent&&K.isPrimary&&K.button===0&&wr(K)},Pt=()=>{qe=null;for(let K of Ie)K.cancel();Ie=[];for(let K of Vn)removeEventListener(K,Be,!0);T.removeAttribute("data-sweep"),pr(be),e?.removeAttribute("data-sweep-kept"),Ae==="run"&&xe()},Oe=()=>{it=performance.now(),st=at.strength,nt=at.gather,Ae="run"},Tt=()=>{Ae="turn",j?.still(),Yn(be),T.setAttribute("data-sweep",""),Fe&&e?.setAttribute("data-sweep-kept","");let K=Promise.resolve(),Ee=!1,De=document.startViewTransition(async()=>{K=Promise.resolve().then(l),Ee=!await Promise.race([K.then(()=>!0,()=>!0),pn(mr).then(()=>!1)]),Ee||Yn(be)});qe=De,De.finished.catch(()=>{}).then(Pt),De.ready.then(()=>{if(Ee){De.skipTransition(),K.catch(()=>{}).then(()=>{xe(),requestAnimationFrame(Oe)});return}let z=(ne,ue=0,pe=0)=>{try{let Te=T.animate({clipPath:[Le(0,ue,pe),Le(1,ue,pe)]},{duration:1e3,fill:"both",easing:"linear",pseudoElement:ne});Te.pause(),Ie.push(Te)}catch{}},le=(ne,ue=0,pe=0)=>{if(!re)return!1;try{let Te=Dt=>{let lt=(B.start+(B.end-B.start)*Dt)*H-re.crest,Wt=te?H-lt-re.length:lt;return J?`${(Wt-ue).toFixed(1)}px ${-pe}px`:`${-ue}px ${(Wt-pe).toFixed(1)}px`},dt=J?`${re.length}px ${I}px`:`${k}px ${re.length}px`,ft=`url("${re.url}")`,bt=T.animate({maskImage:[ft,ft],maskSize:[dt,dt],maskRepeat:["no-repeat","no-repeat"],maskPosition:[Te(0),Te(1)]},{duration:1e3,fill:"both",easing:"linear",pseudoElement:ne});return bt.pause(),Ie.push(bt),!0}catch{return!1}},oe=(ne,ue=0,pe=0)=>{le(ne,ue,pe)||z(ne,ue,pe)};oe("::view-transition-old(root)");let Q=j?.canvas.getBoundingClientRect();if(Q&&oe("::view-transition-new(sweep-lean)",Q.left,Q.top),Fe)try{let ne=T.animate({opacity:[1,1,0,0],offset:[0,Se[0],Se[1],1]},{duration:1e3,fill:"both",easing:"linear",pseudoElement:"::view-transition-old(sweep-keep)"});ne.pause(),Ie.push(ne)}catch{}for(let ne of Vn)addEventListener(ne,Be,{capture:!0,passive:!0});Oe()},()=>K.catch(()=>{}).then(()=>{xe(),Oe()}))},gt=()=>{j?.end(),j=null,ae.end(),qe?.skipTransition(),_.remove(),tn=!1,G&&(G.inert=!1,C?.isConnected&&document.activeElement===document.body&&C.focus({preventScroll:!0}))};return Promise.all([d,pn(h.gather)]).then(me).then(()=>{Me=performance.now(),He=at.gather,Ae="snap"},gt),S.drive(()=>{if(!tn)return!1;let K=performance.now(),{gather:Ee,haze:De,progress:z,strength:le}=at,oe={along:0,ring:0};if(Ae==="waiting"||Ae==="snap"){let Q=F((K-tt)/(h.gather+h.beat));if(Ee=se+Math.max(0,h.hold-se)*Et(Q)*Q,De=Mt?Math.max(Y,Math.min(1,Ee)):Y,le=(Mt?1:.55)*Et(Q),z=h.peek*Et(Q),Ae==="snap"){let ne=Math.max(h.strike,He),ue=ne>0?h.snap*(1-He/ne):0,pe=ue>0?F((K-Me)/ue):1;Ee=He+(ne-He)*gr(pe),De=Y+(1-Y)*Et(pe),le=Math.max(le,Et(pe)),pe>=1&&Tt()}}else if(Ae==="run"){let Q=K-it,ne=F(Q/h.run),ue=Math.max(0,1-Q/h.release)**2;Ee=nt*ue,De=Math.min(1,nt)*ue;let pe=h.rippleRun>0?F(Q/h.rippleRun):1;oe={along:ot.peek+(1-ot.peek)*(1-(1-pe)**2.4),ring:h.ripple*(1-pe)**1.2*Et(F(Q/h.ramp))},z=h.peek+(1-h.peek)*(1-(1-ne)**2.4),le=(ee?1-Et(F((ne-.7)/.3)):(1-ne)**1.2)*(st+(1-st)*Et(F(Q/h.ramp)));for(let Te of Ie)Te.currentTime=F(z)*1e3;if(qe&&z>=$e&&xe(),ne>=1)return gt(),!1}return at={gather:Ee,haze:De,progress:z,strength:le},j?.lean(Ee,De),ae.to(Ee),j?.ripple(oe.along,oe.ring),g.uniform1f(f.uTime,(K-W.born)/1e3),g.uniform1f(f.uProgress,z),g.uniform1f(f.uAlpha,F(le*h.alpha,0,1.5)),g.uniform1f(f.uUnderA,Ae==="run"?je(z):1),g.uniform1f(f.uDusk,F(h.dusk)*F(Ee)),Fe&&U(),g.clear(g.COLOR_BUFFER_BIT),g.drawArrays(g.TRIANGLE_STRIP,0,4),!0}),!0}function Mr(t,e=fr.from){let a=t.getBoundingClientRect(),i=e==="center"&&t.matches('[role="slider"]'),r={x:i?a.right-a.height/2:a.left+a.width/2,y:a.top+a.height/2},s=0;for(let w of document.querySelectorAll("[data-sweep-above]"))s=Math.max(s,w.getBoundingClientRect().bottom);let d=s<r.y?s:0,l=e==="top"?{x:r.x,y:d}:e==="bottom"?{x:r.x,y:innerHeight}:e==="left"?{x:0,y:r.y}:e==="right"?{x:innerWidth,y:r.y}:r,c=e==="center"&&s<r.y?(r.y-s)/ot.reach:1/0,h=i&&t.querySelector('[data-glass-slide="disc"]')||t;return{at:l,keep:t.closest("[data-sweep-keep]")??t,under:h,span:Math.min(innerWidth,innerHeight,c),above:d,from:e}}var Sr=1.05,Wo=1.022,Rr=.06,Xo=5,Ho=.3125,qo=.16,Er=.15,Kn={x:24,y:20},Cn={amount:.45,in:30,out:5,even:4,back:12};function $o(t,e="apart"){let a=jt();if(!a)return null;let i=document.createElement("canvas");i.setAttribute("aria-hidden","true"),i.setAttribute("data-glass-canvas","");let r=i.getContext("2d");if(!r)return null;t.prepend(i);let s=e,d=0,l=0,c=!1,h=null,w=[1,1,1],m=[[.07,.07,.07],[.07,.07,.07]],v=null,S=1,A=!1,W=!1,G=!1,C=!1,_=!1,g={x:0,v:0},f={x:0,v:0},T={x:0,v:0},k={x:1,v:0},I={x:e==="apart"?1:0,v:0},D=e==="apart"?0:1,V=0,j=0,se=!1,Y=0,ae=0,me="",Z="",q="",J=U=>{me!==U&&(me=U,U?t.style.setProperty("--glass-bend",U):t.style.removeProperty("--glass-bend"))},te=()=>{se=!1,C?(f.v+=Kn.x,T.v+=Kn.y):j=qo},ee=()=>1+2*Xo/Math.max(d,1),N={canvas:i,ctx:r,dirty:!0,visible:!0,button:!0,pull:!0,grow:1,step:(U,Ke)=>{if(Ke)return g.x=f.x=T.x=g.v=f.v=T.v=0,I.x=c&&s==="apart"?1:0,I.v=0,D=I.x?0:1,ae=C?1:0,V=j=Y=0,se=!1,J(""),k.x=1,N.grow=1,S!==1&&(N.dirty=!0),S=1,!1;let Se=V>0;V=Math.max(0,V-U);let je=j>0;j=Math.max(0,j-U);let Re=C||Se||je?1:0,Ue=G||N.held===!0||Se,Xe=Ue?Math.min(Sr,ee()):Re?Math.min(Wo,ee()):1,R=At(g,Ue?1:0,Vt.press,U),Mt=At(f,Re,Vt.hoverX,U),Ae=At(T,Re,Vt.hoverY,U),tt=At(k,Xe,Vt.press,U),Me=s==="apart"&&N.visible&&!G,He=c?At(I,Me?1:0,Me?Vt.dropletOut:Vt.dropletIn,U):!1;D=F(D+(Me?-1:1)*U*12),se&&(Me||I.x<Er)&&te(),Y=F(Y+((Se?1:0)-Y)*Math.min(1,U*(Se?Cn.in:Cn.out))),!Se&&Y<.004&&(Y=0),ae=F(ae+(Re-ae)*Math.min(1,U*(Re>ae?Cn.even:Cn.back)));let it=Y*Cn.amount*2*Rr;J(Y?`${(1+it*(f.x-ae)*l/Math.max(d,1)).toFixed(4)} ${(1+it*(T.x-ae)).toFixed(4)}`:""),N.grow=k.x;let st=1-S>.004;return S=st?S+(1-S)*Math.min(1,U*14):1,R||Mt||Ae||tt||He||Se||je||se||Y>0||st},lens:U=>{if(U){d=t.offsetWidth,l=t.offsetHeight;let Q=getComputedStyle(t),ne=Q.borderTopLeftRadius.endsWith("%")?Math.min(d,l)*parseFloat(Q.borderTopLeftRadius)/100:parseFloat(Q.borderTopLeftRadius)||0;h=ne>=Math.min(d,l)/2-.5?null:ne;let ue=c;c=s!=="none"&&[...t.children].some(Ht=>Ht.hasAttribute("data-glass-drop")),c!==ue&&a.wake();let pe=a.resolveColor(Kt(t.parentElement));w=[pe[0],pe[1],pe[2]];let Te="glassReady"in t.dataset,dt=t.style.transition;t.style.transition="none",Te&&delete t.dataset.glassReady;let ft=getComputedStyle(t),bt=a.resolveColor(ft.backgroundColor),Dt=ft.borderTopStyle==="solid"&&parseFloat(ft.borderTopWidth)||0,lt=a.resolveColor(ft.borderTopColor),Wt=ft.backgroundImage!=="none"||ft.borderTopStyle!=="solid"&&ft.borderTopStyle!=="none";Te&&(t.dataset.glassReady="",getComputedStyle(t).backgroundColor),t.style.transition=dt;let Xt=Yt(w,[bt[0],bt[1],bt[2]],bt[3]),St=Dt>0&&lt[3]>.02?Yt(Xt,[lt[0],lt[1],lt[2]],lt[3]):null;A=Wt||bt[3]<.02&&!St;let nn=W?Yt(m[0],m[1],S):Xt,jn=W&&v?Yt(v[0],v[1],S):St??Xt,wt=W&&(nn.some((Ht,an)=>Math.abs(Ht-Xt[an])>.004)||!!v!=!!St);m=[nn,Xt],v=St?[jn,St]:null,S=wt?0:1,W=!0,wt&&a.wake()}if(d<2||l<2)return null;if(A)return _&&(_=!1,delete t.dataset.glassReady),null;let Ke=F(g.x,-.12,1.15),Se=Math.max(.5,k.x),je=yt(1,Math.min(Sr,ee()),Ke)/Se,Re=l*Rr/Se,Ue=c?F(I.x,0,1.06):0,Xe=l*(1+Ho)*Ue,R=l/2*je+Re*T.x,Mt=(d/2-l/2)*je+Re*yt(f.x-T.x,f.x*.5,It(0,.15,Ue)),Ae=Math.max(d/2*je+Re*f.x,Ue>.001?Mt+R:0),tt=N.pulled?.sx??1,Me=N.pulled?.sy??1,He=tt===1&&Me===1?0:Math.max(d,l)<=Ce.smallUntil?Ce.smallStretchMax:Ce.stretchMax,it=Math.ceil(ia(l)/4)+3,st=34*1.5,nt=(22*1.6+st)/Sn,at=Q=>Math.max(8,Math.ceil(Ae*(1+Q)-d/2+2),it),qe=Q=>Math.max(10,Math.ceil(R*(1+Q)-l/2+2),it),Ie=at(He),be=qe(He),xe=Math.round(l*Math.max(.8,nt+.08)+4),Be=be,Pt=He?{x:Ie-at(0),top:be-qe(0)}:void 0,Oe=`${Ie+d/2}px ${Be+l/2}px`,Tt=tt===1&&Me===1?"":`${(1/tt).toFixed(6)} ${(1/Me).toFixed(6)}`;(Tt!==Z||Tt&&Oe!==q)&&(i.style.transformOrigin=q=Oe,i.style.scale=Z=Tt);let gt=t.getBoundingClientRect(),K=F(g.x),Ee=l/Sn,De=yt(Sn*.42,62,K),z=h===null?999:h*(R/(l/2)),le=l*.34*Me*It(0,.15,Ue)*(1-It(.8,1,Ue)),oe=Math.hypot(R*Me,Xe*je*tt/2)-R*Me;return{left:-Ie-t.clientLeft,top:-Be-t.clientTop,width:d+2*Ie,height:l+Be+xe,room:Pt,unit:Ee,cx:Ie+d/2,cy:Be+l/2,hx:((d/2-Xe/2)*je+Re*f.x)*tt,hy:R*Me,radius:z,bodyX:-Xe/2*je*tt,droplet:Ue>.001?{x:Mt*tt,r:R*Me,k:yt(le,Math.min(le,4*oe),D)}:void 0,bevel:h===null?De:Math.min(De,z/Ee*1.2),band:h===null||c?void 0:De*.35,shadow:.12*yt(.55,1,K),shadowSoftness:34*yt(.6,1,K),shadowOffset:22*yt(.5,1,K),strength:1,color:Yt(m[0],m[1],S),border:v?Yt(v[0],v[1],S):void 0,surface:w,edgeClear:.2,cursorLight:!0,pointerLight:!0,screenX:gt.left+gt.width/2,screenY:gt.top+gt.height/2,scale:gt.width/Math.max(d*tt,.001)}},drawn:()=>{_||(_=!0,t.dataset.glassReady="")},lost:()=>{delete t.dataset.glassReady,N.grow=1}},ve=()=>t.matches(":disabled, [aria-disabled='true']"),de=()=>{N.dirty=!0,a.wake()},B=()=>{ve()||(G=!0,a.wake())},ye=()=>{G=!1,a.wake()},ke=U=>{U.pointerType!=="mouse"||ve()||(C=!0,de())},Le=()=>{G=!1,C=!1,de()};t.addEventListener("pointerdown",B),t.addEventListener("pointerup",ye),t.addEventListener("pointercancel",ye),t.addEventListener("pointerenter",ke),t.addEventListener("pointerleave",Le);let H=new IntersectionObserver(([U])=>{N.visible=U.isIntersecting,de()});H.observe(t);let we=new ResizeObserver(de);we.observe(t);let re=new MutationObserver(de);re.observe(t,{childList:!0,attributes:!0,attributeFilter:["class","disabled","aria-disabled","data-state"]});let $e=matchMedia("(prefers-color-scheme: dark)"),Fe=()=>{N.repaint=!0,de()};return $e.addEventListener?.("change",Fe),a.add(N),{setDroplet(U){let Ke=s;s=U,Ke!==U&&Ke!=="none"&&U!=="none"&&(c&&U==="merged"&&I.x>=Er?se=!0:te()),de()},pulse(U=.72){C&&(f.v+=Kn.x,T.v+=Kn.y),V=Math.max(0,U),a.light(N),de()},poke:de,destroy(){a.remove(N),r.clearRect(0,0,i.width,i.height),i.remove(),H.disconnect(),we.disconnect(),re.disconnect(),$e.removeEventListener?.("change",Fe),t.removeEventListener("pointerdown",B),t.removeEventListener("pointerup",ye),t.removeEventListener("pointercancel",ye),t.removeEventListener("pointerenter",ke),t.removeEventListener("pointerleave",Le),delete t.dataset.glassReady,t.style.removeProperty("--glass-bend")}}}function Vo(t,e){let a=Mr(t,e.from??"center");return yr({...a,colors:e.colors,work:e.work,change:e.change})}window.WorkThinkGlass={mountGlassButton:$o,runOpticalSweep:Vo};})();
