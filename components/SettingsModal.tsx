"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useSettings } from "@/hooks/useSettings";
import { getNotificationPermissionHint, useNotificationPermission } from "@/hooks/useRunCompletionNotification";
import { DEFAULT_APP_SETTINGS } from "@/lib/settings";
import { EyeOff, RotateCcw } from "lucide-react";

interface SettingsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function SettingsModalBody({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const { settings, updateSettings } = useSettings();
  const [localSettings, setLocalSettings] = useState(settings);
  const { availability: notificationAvailability, request: requestNotificationPermission } = useNotificationPermission();
  const notificationHint = getNotificationPermissionHint(notificationAvailability);

  // Permission is requested from the switch click. The option stays off without permission.
  const handleNotifyChange = async (checked: boolean) => {
    const permitted = checked && (await requestNotificationPermission()) === "granted";
    setLocalSettings((current) => ({ ...current, notifyOnCompletion: permitted }));
  };

  const handleSave = () => {
    updateSettings(localSettings);
    onOpenChange(false);
  };

  // Reset changes the draft only. Save persists it, Cancel discards it.
  const handleReset = () => {
    setLocalSettings(DEFAULT_APP_SETTINGS);
  };

  const handleCancel = () => {
    setLocalSettings(settings);
    onOpenChange(false);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Settings</DialogTitle>
        <DialogDescription>
          Configure default values and application behavior
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-6 py-4">
        <div className="space-y-4">
          <h3 className="text-sm font-semibold">Execution Settings</h3>

          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="stopOnError">Stop on First Error</Label>
              <p className="text-sm text-muted-foreground">
                Stop execution after the current task fails instead of continuing through the queue
              </p>
            </div>
            <Switch
              id="stopOnError"
              checked={localSettings.stopOnFirstError}
              onCheckedChange={(checked: boolean) =>
                setLocalSettings({ ...localSettings, stopOnFirstError: checked })
              }
            />
          </div>

          <div className="flex items-center justify-between gap-6">
            <div className="space-y-0.5">
              <Label htmlFor="notifyOnCompletion">Notify When a Run Finishes</Label>
              <p id="notifyOnCompletion-description" className="text-sm text-muted-foreground">
                {notificationHint ??
                  "Show a browser notification with the result counts when a run finishes while the tab is hidden"}
              </p>
            </div>
            <Switch
              id="notifyOnCompletion"
              aria-describedby="notifyOnCompletion-description"
              checked={localSettings.notifyOnCompletion && notificationAvailability === "granted"}
              disabled={notificationAvailability === "unsupported" || notificationAvailability === "denied"}
              onCheckedChange={(checked: boolean) => void handleNotifyChange(checked)}
            />
          </div>
        </div>

        <div className="space-y-4 border-t border-border/70 pt-6">
          <div className="flex items-center gap-2">
            <EyeOff aria-hidden="true" className="size-4 text-hydrate" />
            <h3 className="text-sm font-semibold">Presentation Settings</h3>
          </div>

          <div className="flex items-center justify-between gap-6">
            <div className="space-y-0.5">
              <Label htmlFor="demoMode">Demo Mode</Label>
              <p className="text-sm text-muted-foreground">
                Blur tenant and operator identity data during screen shares and demonstrations
              </p>
            </div>
            <Switch
              id="demoMode"
              checked={localSettings.demoMode}
              onCheckedChange={(checked: boolean) =>
                setLocalSettings({ ...localSettings, demoMode: checked })
              }
            />
          </div>
        </div>
      </div>

      <DialogFooter className="gap-2">
        <Button variant="outline" onClick={handleReset}>
          <RotateCcw className="size-4 mr-2" />
          Reset to Defaults
        </Button>
        <div className="flex-1" />
        <Button variant="outline" onClick={handleCancel}>
          Cancel
        </Button>
        <Button onClick={handleSave}>Save Changes</Button>
      </DialogFooter>
    </>
  );
}

export function SettingsModal({ open, onOpenChange }: SettingsModalProps) {
  const [openSession, setOpenSession] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setOpenSession((count) => count + 1);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <SettingsModalBody key={openSession} onOpenChange={onOpenChange} />
      </DialogContent>
    </Dialog>
  );
}
