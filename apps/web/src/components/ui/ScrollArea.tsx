import { ScrollArea as Primitive } from "radix-ui";
import type { ComponentProps, ComponentPropsWithoutRef, Ref } from "react";
import "./scroll-area.css";

type Axis = "vertical" | "horizontal" | "both";
type ViewportProps = Omit<ComponentPropsWithoutRef<"div">, "children"> & {
  [key: `data-${string}`]: unknown;
};

type ScrollAreaProps = Omit<ComponentProps<typeof Primitive.Root>, "asChild" | "type"> & {
  axis?: Axis;
  viewportProps?: ViewportProps;
  viewportClassName?: string;
  viewportRef?: Ref<HTMLDivElement>;
  contentClassName?: string;
};

function ScrollBar({ orientation }: { orientation: Exclude<Axis, "both"> }) {
  return (
    <Primitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      data-page-swipe-ignore=""
      orientation={orientation}
    >
      <Primitive.Thumb data-slot="scroll-area-thumb" />
    </Primitive.Scrollbar>
  );
}

export function ScrollArea({
  axis = "vertical",
  viewportRef,
  viewportClassName,
  viewportProps,
  contentClassName,
  children,
  ...rootProps
}: ScrollAreaProps) {
  return (
    <Primitive.Root {...rootProps} data-slot="scroll-area" data-axis={axis} type="auto">
      <Primitive.Viewport
        {...viewportProps}
        ref={viewportRef}
        className={viewportClassName ?? viewportProps?.className}
        data-slot="scroll-area-viewport"
        disableImplicitContentElement
      >
        {/* Let the owning layout use grid/flex instead of Radix's inline table default. */}
        <Primitive.Content
          data-slot="scroll-area-content"
          className={contentClassName}
          style={{ display: undefined }}
        >
          {children}
        </Primitive.Content>
      </Primitive.Viewport>
      {axis !== "horizontal" && <ScrollBar orientation="vertical" />}
      {axis !== "vertical" && <ScrollBar orientation="horizontal" />}
      {axis === "both" && <Primitive.Corner />}
    </Primitive.Root>
  );
}
