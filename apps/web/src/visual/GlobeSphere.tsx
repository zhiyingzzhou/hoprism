import createGlobe from "cobe";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { useI18n } from "@/i18n";
import { subscribeThemeChange } from "@/lib/theme-events";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { MapLayers } from "./FlatMapSvg";
import {
  type Camera,
  cameraForCode,
  createGlobeProjector,
  globeScale,
  globeSize,
  hasVisiblePoint,
  initialCamera,
  type MapGeometry,
} from "./globe-geometry";
import { type GlobePaint, globePaint } from "./globe-theme";
import { type ColorMode, defaultCamera, type GlobeView } from "./useGlobeViewState";

export type GlobeFocus = { code: string; seq: number } | null;

export function GlobeSphere({
  data,
  view,
  color,
  reset,
  focus = null,
  handledFocusSeq,
}: {
  data: MapGeometry;
  view: GlobeView;
  color: ColorMode;
  reset: number;
  focus?: GlobeFocus;
  handledFocusSeq: RefObject<number>;
}) {
  const { t } = useI18n();
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<SVGGElement>(null);
  const globe = useRef<ReturnType<typeof createGlobe> | null>(null);
  const frame = useRef(0);
  const flyFrame = useRef(0);
  const held = useRef<{ id: number; x: number; y: number; camera: Camera } | null>(null);
  const camera = view.camera;
  const [landReady, setLandReady] = useState(false);
  const paint = useRef<GlobePaint | null>(null);
  const latestData = useRef(data);
  latestData.current = data;
  const hadArcs = useRef(data.arcs.length > 0);
  const projectorRef = useRef<ReturnType<typeof createGlobeProjector> | null>(null);
  const lastArcD = useRef<string[]>([]);
  const lastPointTransform = useRef<string[]>([]);
  const lastPointVisible = useRef<boolean[]>([]);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  const readFrame = useEffectEvent((next: Record<string, unknown>) => {
    camera.current ??= initialCamera(data);
    Object.assign(next, camera.current ?? defaultCamera, paint.current, {
      width: canvas.current?.width,
      height: canvas.current?.height,
    });
  });

  const drawFrame = useEffectEvent(() => {
    const scene = globe.current;
    if (!scene) return;
    for (const mesh of scene.instances.values()) mesh.onRender?.(mesh);
    scene.render();
    if (!layer.current) return;
    if (!projectorRef.current) {
      projectorRef.current = createGlobeProjector();
    }
    const projection = projectorRef.current;
    projection.update(camera.current ?? defaultCamera);
    const elements = layer.current.children;
    for (let index = 0; index < data.arcs.length; index++) {
      const arc = data.arcs[index];
      const el = elements[index];
      if (!arc || !el) continue;
      const d = projection.path(arc.line) ?? "";
      if (lastArcD.current[index] !== d) {
        lastArcD.current[index] = d;
        el.setAttribute("d", d);
      }
    }
    for (let index = 0; index < data.points.length; index++) {
      const marker = elements[data.arcs.length + index] as SVGGElement | undefined;
      const pointItem = data.points[index];
      if (!marker || !pointItem) continue;
      const point = projection.point(pointItem.position);
      const visible = point !== null && point !== undefined;
      if (lastPointVisible.current[index] !== visible) {
        lastPointVisible.current[index] = visible;
        marker.style.display = visible ? "" : "none";
      }
      if (point) {
        const transform = `translate(${point})`;
        if (lastPointTransform.current[index] !== transform) {
          lastPointTransform.current[index] = transform;
          marker.setAttribute("transform", transform);
        }
      }
    }
  });

  const redraw = useEffectEvent(() => {
    if (globe.current && !frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        drawFrame();
      });
  });

  const stopFly = useEffectEvent(() => {
    if (flyFrame.current) {
      cancelAnimationFrame(flyFrame.current);
      flyFrame.current = 0;
    }
  });

  const { setUnsupported, setRotating } = view;
  useEffect(() => {
    const repaint = () => {
      if (canvas.current) paint.current = globePaint(canvas.current, color);
      redraw();
    };
    repaint();
    return subscribeThemeChange(repaint);
  }, [color]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const fail = () => {
      setUnsupported(true);
      setRotating(false);
    };
    let instance: ReturnType<typeof createGlobe>;
    let resizeListener: EventListenerOrEventListenerObject | null = null;
    if (!paint.current) {
      fail();
      return;
    }
    const hadOwnAddListener = Object.hasOwn(window, "addEventListener");
    const originalAddListener = window.addEventListener;
    window.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === "resize" && !resizeListener) {
        resizeListener = listener;
      }
      return originalAddListener.call(window, type, listener, options);
    }) as typeof window.addEventListener;
    try {
      instance = createGlobe(element, {
        width: globeSize,
        height: globeSize,
        devicePixelRatio: Math.min(devicePixelRatio, 1.5),
        ...defaultCamera,
        scale: globeScale,
        markers: [],
        markerColor: paint.current.baseColor,
        mapSamples: 10000,
        mapBaseBrightness: 0,
        diffuse: 0.8,
        ...paint.current,
        onRender: readFrame,
      });
    } catch {
      fail();
      return;
    } finally {
      if (hadOwnAddListener) {
        window.addEventListener = originalAddListener;
      } else {
        delete (window as { addEventListener?: typeof window.addEventListener }).addEventListener;
      }
    }
    const context = element.getContext("webgl2") || element.getContext("webgl");
    if (!context) {
      instance?.destroy();
      fail();
      return;
    }
    globe.current = instance;
    instance.toggle(false);
    const observer = new ResizeObserver(() => {
      instance.resize();
      redraw();
    });
    observer.observe(element);
    let readyFrame = 0;
    let started = performance.now();
    const resume = () => {
      if (!document.hidden) started = performance.now();
    };
    document.addEventListener("visibilitychange", resume);
    const waitForLandTexture = () => {
      if (context.isContextLost()) {
        fail();
        return;
      }
      const target = context.TEXTURE_2D;
      if (
        context.getParameter(context.TEXTURE_BINDING_2D) &&
        context.getTexParameter(target, context.TEXTURE_MIN_FILTER) === context.NEAREST
      ) {
        drawFrame();
        setLandReady(true);
      } else if (performance.now() - started > 15000 && !document.hidden) {
        fail();
      } else {
        readyFrame = requestAnimationFrame(waitForLandTexture);
      }
    };
    waitForLandTexture();
    element.addEventListener("webglcontextlost", fail);
    redraw();
    return () => {
      if (resizeListener) {
        window.removeEventListener("resize", resizeListener);
      }
      element.removeEventListener("webglcontextlost", fail);
      document.removeEventListener("visibilitychange", resume);
      observer.disconnect();
      cancelAnimationFrame(readyFrame);
      cancelAnimationFrame(frame.current);
      stopFly();
      frame.current = 0;
      globe.current = null;
      instance.destroy();
      try {
        context.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {}
      const refs = instance as { gl?: unknown; canvas?: unknown };
      refs.gl = null;
      refs.canvas = null;
    };
  }, [setUnsupported, setRotating]);

  const lastReset = useRef(reset);
  useLayoutEffect(() => {
    lastArcD.current.length = 0;
    lastPointTransform.current.length = 0;
    lastPointVisible.current.length = 0;
    if (lastReset.current !== reset) {
      lastReset.current = reset;
      stopFly();
    }
    const nowHasArcs = data.arcs.length > 0;
    const arcsAppeared = !hadArcs.current && nowHasArcs;
    hadArcs.current = nowHasArcs;
    if (
      data.points.length > 0 &&
      (!camera.current ||
        (!view.userMoved.current && (arcsAppeared || !hasVisiblePoint(data, camera.current))))
    ) {
      const next = initialCamera(data);
      if (next) camera.current = next;
    }
    if (globe.current) {
      if (frame.current) {
        cancelAnimationFrame(frame.current);
        frame.current = 0;
      }
      drawFrame();
    } else {
      redraw();
    }
  }, [data, reset, camera, view.userMoved]);

  useEffect(() => {
    if (!focus || focus.seq <= handledFocusSeq.current) return;
    const target = cameraForCode(focus.code);
    if (!target) {
      handledFocusSeq.current = focus.seq;
      return;
    }
    view.userMoved.current = true;
    if (flyFrame.current) {
      cancelAnimationFrame(flyFrame.current);
      flyFrame.current = 0;
    }
    if (reducedMotion) {
      handledFocusSeq.current = focus.seq;
      camera.current = target;
      redraw();
      return;
    }
    const startCam = camera.current ?? initialCamera(latestData.current) ?? defaultCamera;
    let dPhi = (target.phi - startCam.phi) % (2 * Math.PI);
    if (dPhi > Math.PI) dPhi -= 2 * Math.PI;
    if (dPhi < -Math.PI) dPhi += 2 * Math.PI;
    const dTheta = target.theta - startCam.theta;
    const duration = 300;
    const started = performance.now();
    const step = (now: number) => {
      handledFocusSeq.current = focus.seq;
      const t = Math.min(1, (now - started) / duration);
      const ease = 1 - (1 - t) ** 3;
      camera.current = {
        phi: startCam.phi + dPhi * ease,
        theta: startCam.theta + dTheta * ease,
      };
      drawFrame();
      if (t < 1) {
        flyFrame.current = requestAnimationFrame(step);
      } else {
        flyFrame.current = 0;
      }
    };
    flyFrame.current = requestAnimationFrame(step);
    return () => {
      if (flyFrame.current) {
        cancelAnimationFrame(flyFrame.current);
        flyFrame.current = 0;
      }
    };
  }, [focus, handledFocusSeq, camera, view.userMoved, reducedMotion]);

  useEffect(() => {
    if (!view.rotating || reducedMotion) return;
    if (flyFrame.current) {
      cancelAnimationFrame(flyFrame.current);
      flyFrame.current = 0;
    }
    camera.current ??= initialCamera(latestData.current) ?? { ...defaultCamera };
    let raf = 0;
    let last = performance.now();
    let inView = true;
    const stopLoop = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    const tick = (now: number) => {
      raf = 0;
      if (document.hidden || !inView) return;
      if (!held.current) {
        const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
        camera.current ??= initialCamera(latestData.current) ?? { ...defaultCamera };
        camera.current.phi += 0.18 * dt;
        drawFrame();
      }
      last = now;
      raf = requestAnimationFrame(tick);
    };
    const startLoop = () => {
      if (raf || document.hidden || !inView) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    const sync = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };
    const element = canvas.current;
    const io =
      element && typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver((entries) => {
            inView = entries[0]?.isIntersecting ?? true;
            if (inView) startLoop();
            else stopLoop();
          })
        : null;
    if (element && io) io.observe(element);
    document.addEventListener("visibilitychange", sync);
    startLoop();
    return () => {
      stopLoop();
      io?.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [view.rotating, camera, reducedMotion]);

  function move(phi: number, theta: number) {
    stopFly();
    view.userMoved.current = true;
    camera.current = {
      phi,
      theta: Math.max(-Math.PI / 2, Math.min(Math.PI / 2, theta)),
    };
    redraw();
  }

  return (
    <div className="globe-sphere" aria-busy={!landReady}>
      {!landReady && (
        <LoadingSkeleton
          className="globe-loading"
          kind="chart"
          label={t("visual.globe.loadingBaseMap")}
        >
          <SkeletonBlock shape="circle" />
        </LoadingSkeleton>
      )}
      <canvas
        ref={canvas}
        role="img"
        aria-label={t("visual.globe.canvasAria")}
        tabIndex={0}
        onKeyDown={(event) => {
          const angle = camera.current ?? defaultCamera;
          if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
          event.preventDefault();
          setRotating(false);
          move(
            angle.phi + (event.key === "ArrowRight" ? 0.22 : event.key === "ArrowLeft" ? -0.22 : 0),
            angle.theta + (event.key === "ArrowUp" ? 0.13 : event.key === "ArrowDown" ? -0.13 : 0),
          );
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary) return;
          stopFly();
          view.userMoved.current = true;
          setRotating(false);
          held.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            camera: { ...(camera.current ?? defaultCamera) },
          };
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            held.current = null;
          }
        }}
        onPointerMove={(event) => {
          const start = held.current;
          if (start?.id === event.pointerId)
            move(
              start.camera.phi + (event.clientX - start.x) / 120,
              start.camera.theta + (event.clientY - start.y) / 180,
            );
        }}
        onPointerCancel={() => {
          held.current = null;
        }}
        onPointerUp={() => {
          held.current = null;
        }}
        onLostPointerCapture={() => {
          held.current = null;
        }}
      />
      <svg aria-hidden="true" className="globe-overlay" viewBox={`0 0 ${globeSize} ${globeSize}`}>
        <MapLayers data={data} flat={false} labels={view.labels} layerRef={layer} />
      </svg>
    </div>
  );
}
