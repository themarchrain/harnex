import { cn } from "@/components/lib/utils.js";
import harnexLogo from "@/assets/harnex-logo.png";

export function ZCodeAboutLogo({ className }: { className?: string }) {
  return (
    <img
      src={harnexLogo}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn("shrink-0 select-none object-contain", className)}
    />
  );
}

export function ZCodeWordmarkLogo({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-block shrink-0 select-none font-semibold leading-none tracking-[-0.02em]",
        className,
      )}
      aria-hidden="true"
    >
      Harnex
    </span>
  );
}
