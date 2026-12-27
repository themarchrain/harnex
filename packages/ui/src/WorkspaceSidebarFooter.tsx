import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { Settings } from "lucide-react";
import { memo } from "react";
import { TID_TASK_SETTINGS_BUTTON } from "@zcode/shared/test-ids";

export const WorkspaceSidebarFooter = memo(function WorkspaceSidebarFooterComponent({
  onSettingsButtonClick,
  className,
}: {
  onSettingsButtonClick?: () => void;
  className?: string;
}) {
  const { intl } = useZCodeIntl();
  const label = intl.formatMessage({ id: "settings.title" });

  return (
    <footer className={cn("shrink-0 px-2 pt-1 pb-3", className)}>
      <Button
        type="button"
        variant="ghost"
        size="lg"
        data-testid={TID_TASK_SETTINGS_BUTTON}
        aria-label={label}
        disabled={!onSettingsButtonClick}
        onClick={onSettingsButtonClick}
        className="w-full justify-start gap-2.5 rounded-lg px-3 text-foreground hover:bg-surface-hover"
      >
        <Settings className="size-4 shrink-0" />
        <span className="truncate text-ui-base">{label}</span>
      </Button>
    </footer>
  );
});
