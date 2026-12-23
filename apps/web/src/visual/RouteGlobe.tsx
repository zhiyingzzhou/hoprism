import { MapPin, Pause, Play, RotateCcw } from "lucide-react";
import { lazy, useId, useMemo, useRef, useState } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { PageLoader } from "@/components/PageLoader";
import { Segmented } from "@/components/panel/Segmented";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/i18n";
import { countryName } from "@/lib/region";
import { explainMissingLinks, type GeoCoverage, type GeoLink, type Region } from "./atlas-model";
import { FlatMapSvg } from "./FlatMapSvg";
import type { GlobeFocus } from "./GlobeSphere";
import { initialCamera, mapGeometry, maxGlobeLinks } from "./globe-geometry";
import { useRootDarkMode } from "./globe-theme";
import {
  type ColorMode,
  colorOptions,
  emptyLinks,
  type GlobeView,
  projections,
  useGlobeViewState,
} from "./useGlobeViewState";
import "./globe-map.css";

const GlobeSphere = lazy(() => import("./GlobeSphere").then((m) => ({ default: m.GlobeSphere })));

export { useGlobeViewState };

export default function RouteGlobe({
  regions,
  unmapped,
  links,
  coverage,
  view,
  waiting = false,
}: {
  regions: Region[];
  unmapped: number;
  links: GeoLink[];
  coverage?: GeoCoverage;
  view: GlobeView;
  waiting?: boolean;
}) {
  const { t, language } = useI18n();
  const flat = view.projection === "2d";
  const supported = !view.unsupported;
  const dark = useRootDarkMode();
  const theme = dark ? "dark" : "light";
  const color: ColorMode = flat ? theme : (view.color ?? theme);
  const data = useMemo(
    () => mapGeometry(regions, view.showLinks ? links : emptyLinks, flat),
    [regions, links, view.showLinks, flat],
  );
  const [reset, setReset] = useState(0);
  const [focus, setFocus] = useState<GlobeFocus>(null);
  const focusSeqRef = useRef(0);
  const handledFocusSeqRef = useRef(0);
  const landMask = useId();

  const fallback = (
    <div className="globe-fallback">
      <p>{t("visual.globe.webglFallback")}</p>
      <Button type="button" size="sm" variant="outline" onClick={() => view.setProjection("2d")}>
        {t("visual.globe.view2d")}
      </Button>
    </div>
  );
  return (
    <div className="globe-view" data-color={color}>
      {/* biome-ignore lint/a11y/useSemanticElements: globe display toolbar */}
      <div
        role="group"
        aria-label={t("visual.globe.toolbarAria")}
        className="atlas-toolbar globe-toolbar"
      >
        <Segmented
          size="sm"
          aria-label={t("visual.globe.projectionAria")}
          options={projections}
          value={view.projection}
          onChange={(mode) => {
            if (mode === "3d" && view.unsupported) view.setUnsupported(false);
            view.setProjection(mode);
            view.setRotating(false);
            setFocus(null);
          }}
        />
        <label className="globe-switch">
          <Switch
            checked={view.showLinks}
            onCheckedChange={view.setShowLinks}
            aria-label={t("visual.globe.showLinks")}
          />
          {t("visual.globe.showLinks")}
        </label>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-pressed={view.labels}
          onClick={() => view.setLabels(!view.labels)}
          disabled={!flat && !supported}
        >
          <MapPin />
          {view.labels ? t("visual.globe.hideLabels") : t("visual.globe.showLabels")}
        </Button>
        {!flat && supported && (
          <>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-pressed={view.rotating}
              onClick={() => view.setRotating(!view.rotating)}
            >
              {view.rotating ? <Pause /> : <Play />}
              {view.rotating ? t("visual.globe.pauseRotation") : t("visual.globe.startRotation")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                view.userMoved.current = false;
                view.camera.current = initialCamera(data);
                view.setRotating(false);
                setFocus(null);
                setReset((value) => value + 1);
              }}
            >
              <RotateCcw />
              {t("visual.globe.reset")}
            </Button>
            <Choice
              aria-label={t("visual.globe.colorAria")}
              value={color}
              onValueChange={(value) => view.setColor(value as ColorMode)}
              options={colorOptions.map((option) => ({
                value: option.value,
                label: t(option.labelKey),
              }))}
            />
          </>
        )}
      </div>

      {waiting ? (
        <LoadingSkeleton kind="chart" label={t("visual.atlas.loading")} className="globe-body">
          <div className="globe-stage">
            {flat ? (
              <SkeletonBlock
                shape="rect"
                style={{ width: "100%", aspectRatio: 2, height: "auto" }}
              />
            ) : (
              <div className="globe-sphere">
                <div className="globe-loading">
                  <SkeletonBlock shape="circle" />
                </div>
              </div>
            )}
          </div>
          <div className="globe-facts">
            <SkeletonBlock style={{ width: "9ch" }} />
            <SkeletonBlock style={{ width: "16ch" }} />
            <SkeletonBlock style={{ width: "14ch" }} />
          </div>
        </LoadingSkeleton>
      ) : (
        <div className="globe-body">
          <div className="globe-stage">
            {flat ? (
              <FlatMapSvg
                landMask={landMask}
                regionCount={regions.length}
                data={data}
                labels={view.labels}
              />
            ) : supported ? (
              <PageLoader
                fallback={
                  <div className="globe-sphere">
                    <div className="globe-loading">
                      <SkeletonBlock shape="circle" />
                    </div>
                  </div>
                }
                errorFallback={fallback}
              >
                <GlobeSphere
                  reset={reset}
                  focus={focus}
                  handledFocusSeq={handledFocusSeqRef}
                  data={data}
                  view={view}
                  color={color}
                />
              </PageLoader>
            ) : (
              fallback
            )}
          </div>
          <div className="globe-facts">
            <h3>{t("visual.globe.destinationsHeading", { count: regions.length })}</h3>
            <p className="atlas-note">{t("visual.globe.unmappedSummary", { count: unmapped })}</p>
            {regions.length ? (
              <ScrollArea viewportClassName="globe-regions-scroll">
                <ul className="globe-regions">
                  {regions.map(({ code, count }) => (
                    <li key={code}>
                      <Button
                        type="button"
                        variant="plain"
                        focus="inset"
                        className="globe-region-btn"
                        disabled={!supported}
                        onClick={() => {
                          view.setRotating(false);
                          if (flat) {
                            view.setProjection("3d");
                          }
                          setFocus({ code, seq: ++focusSeqRef.current });
                        }}
                      >
                        <span>{code}</span>
                        {countryName(code, language)}
                        <b>{count}</b>
                      </Button>
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            ) : (
              <p className="atlas-note">{t("visual.globe.noMappedRegions")}</p>
            )}
            {view.showLinks && (
              <div className="globe-links-note">
                <strong>{t("visual.globe.crossRegionLinks")}</strong>
                {data.arcs.length ? (
                  <>
                    <p className="globe-key">
                      <span>
                        <i data-mark="source" />
                        {t("visual.globe.legendSource")}
                      </span>
                      {data.arcs.some((arc) => arc.relay) && (
                        <span>
                          <i data-mark="relay" />
                          {t("visual.globe.legendRelay")}
                        </span>
                      )}
                      <span>
                        <i data-mark="destination" />
                        {t("visual.globe.legendDestination")}
                      </span>
                    </p>
                    <p className="atlas-note">
                      {links.length > maxGlobeLinks
                        ? t("visual.globe.linksTopSummary", {
                            shown: maxGlobeLinks,
                            total: links.length,
                          })
                        : t("visual.globe.linksTotalSummary", { total: data.arcs.length })}
                      {data.arcs.some((arc) => arc.relay)
                        ? t("visual.globe.linksWithRelayNote")
                        : t("visual.globe.linksDirectNote")}
                    </p>
                  </>
                ) : (
                  <p className="atlas-note">{coverage && explainMissingLinks(coverage)}</p>
                )}
              </div>
            )}
            <p className="atlas-note globe-disclaimer">{t("visual.globe.disclaimer")}</p>
          </div>
        </div>
      )}
    </div>
  );
}
