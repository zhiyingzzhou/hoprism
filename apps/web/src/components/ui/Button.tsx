import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "../../lib/utils.ts";

export const controlFocus = cva(
  "outline-none disabled:pointer-events-none disabled:opacity-50 aria-disabled:opacity-50",
  {
    variants: {
      focus: {
        outer: "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
        inset:
          "focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2",
      },
    },
    defaultVariants: { focus: "outer" },
  },
);
const pressedSurface =
  "aria-pressed:bg-highlight-soft aria-pressed:text-primary-text classic:aria-pressed:bg-accent classic:aria-pressed:text-accent-foreground";
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full text-sm font-medium whitespace-nowrap select-none transition-[color,background-color,border-color,box-shadow,transform] motion-safe:active:scale-[0.97] aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        plain: "",
        default: "bg-primary text-primary-foreground hover:bg-primary-hover classic:shadow-pop",
        destructive:
          "bg-destructive-solid text-destructive-foreground hover:bg-destructive-hover focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
        outline: cn(
          "border bg-card text-foreground hover:bg-muted aria-pressed:border-primary/40",
          pressedSurface,
        ),
        secondary: cn(
          "border border-transparent bg-muted text-foreground hover:bg-accent hover:text-accent-foreground",
          pressedSurface,
        ),
        ghost: cn("text-muted-foreground hover:bg-muted hover:text-foreground", pressedSurface),
        link: "text-primary-text underline-offset-4 hover:underline",
      },
      tone: {
        default: "",
        destructive: "",
      },
      size: {
        default: "h-9 px-4 text-control",
        xs: "h-6 gap-1 rounded-full px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 rounded-full px-3.5 text-xs has-[>svg]:px-2.5",
        lg: "h-10 rounded-full px-6 has-[>svg]:px-4",
        icon: "size-9",
        "icon-xs": "size-6 rounded-full [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8",
        "card-action": "card-action-size",
        "icon-lg": "size-10",
      },
    },
    compoundVariants: [
      {
        variant: "ghost",
        tone: "destructive",
        className:
          "text-destructive-text hover:bg-destructive/12 hover:text-destructive-text focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
      },
      {
        variant: "outline",
        tone: "destructive",
        className:
          "border-destructive/35 text-destructive-text hover:bg-destructive/12 hover:text-destructive-text focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
      },
    ],
    defaultVariants: {
      variant: "default",
      tone: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  tone = "default",
  size = "default",
  asChild = false,
  focus,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> &
  VariantProps<typeof controlFocus> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";
  const resolvedClassName =
    variant === "plain"
      ? [controlFocus({ focus }), className].filter(Boolean).join(" ")
      : cn(controlFocus({ focus }), buttonVariants({ variant, tone, size }), className);

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-tone={tone !== "default" ? tone : undefined}
      data-size={size}
      className={resolvedClassName}
      {...props}
    />
  );
}

const iconSizes = {
  compact: "size-8 pointer-coarse:size-11 [&_svg]:size-icon-sm",
  rail: "size-8 md:w-5 md:h-8 md:p-0 pointer-coarse:size-11 [&_svg]:size-icon-sm",
  inline: "size-6 pointer-coarse:size-9 [&_svg]:size-3.5",
  toolbar: "size-10 pointer-coarse:size-11 [&_svg]:size-icon-sm",
  navigation: "size-9 pointer-coarse:size-11 pointer-coarse:active:scale-100 [&_svg]:size-icon-sm",
};

type IconBtnProps = React.ComponentProps<"button"> &
  VariantProps<typeof controlFocus> & {
    label: string;
    size?: keyof typeof iconSizes;
    tone?: "default" | "destructive";
    active?: boolean;
    bare?: boolean;
    asChild?: boolean;
    tooltip?: string | false;
    tooltipSide?: "top" | "bottom" | "left" | "right";
  };

function IconBtn({
  size = "compact",
  tone = "default",
  label,
  active,
  bare,
  asChild = false,
  tooltip,
  tooltipSide,
  focus,
  children,
  className,
  ...props
}: IconBtnProps) {
  const tooltipContent = tooltip === false ? undefined : (tooltip ?? label);
  return (
    <Button
      type={asChild ? undefined : "button"}
      asChild={asChild}
      focus={focus}
      variant="plain"
      data-icon-btn=""
      data-tone={tone !== "default" ? tone : undefined}
      aria-label={label}
      data-tooltip-content={tooltipContent}
      data-tooltip-side={tooltipContent ? tooltipSide : undefined}
      className={cn(
        iconSizes[size],
        "grid shrink-0 place-items-center rounded-full text-muted-foreground transition-[color,background-color,border-color,box-shadow,transform] hover:bg-muted hover:text-foreground motion-safe:active:scale-95 disabled:opacity-50",
        tone === "destructive" && "hover:bg-destructive/12 hover:text-destructive-text",
        !bare && (size === "toolbar" ? "tool-surface" : "icon-surface"),
        active &&
          "border-transparent bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground classic:bg-accent classic:text-accent-foreground classic:hover:bg-accent classic:hover:text-accent-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </Button>
  );
}

export { Button, buttonVariants, IconBtn };

export function FieldTrigger({ className, ...props }: React.ComponentProps<"button">) {
  return (
    <Button
      type="button"
      variant="plain"
      focus="inset"
      className={cn(
        "field-control field-surface inline-flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-xl px-3 text-sm font-normal text-foreground transition-colors",
        className,
      )}
      {...props}
    />
  );
}
