import { useAppData } from "@/context/app-data-context";
import { PreferencesPanel } from "@/components/settings/preferences-panel";
import { TransferTools } from "@/components/settings/transfer-tools";

export function SettingsScreen({ darkMode, onDarkModeChange }: { darkMode: boolean; onDarkModeChange: (darkMode: boolean) => void }) {
    const { workspaceId } = useAppData();
    return <div className="settings-stack"><PreferencesPanel darkMode={darkMode} onDarkModeChange={onDarkModeChange} /><TransferTools key={workspaceId} /></div>;
}
