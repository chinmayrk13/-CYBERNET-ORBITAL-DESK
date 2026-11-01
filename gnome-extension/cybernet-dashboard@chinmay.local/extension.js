import GLib from 'gi://GLib';
import { GObject } from 'gi://GObject';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';

const APP_DIR = GLib.build_filenamev([GLib.get_home_dir(), 'y2k-cyber-dashboard']);

const CybernetToggle = GObject.registerClass(
class CybernetToggle extends QuickSettings.QuickToggle {
  constructor() {
    super({
      title: 'CYBERNET DESK',
      subtitle: 'Open dashboard',
      iconName: 'audio-x-generic-symbolic',
      toggleMode: false,
    });
    this.connect('clicked', () => {
      try {
        GLib.spawn_async(APP_DIR, ['npm', 'start'], null, GLib.SpawnFlags.SEARCH_PATH, null);
      } catch (error) {
        console.error(`[Cybernet] Could not launch dashboard: ${error.message}`);
      }
    });
  }
});

const CybernetIndicator = GObject.registerClass(
class CybernetIndicator extends QuickSettings.SystemIndicator {
  constructor() {
    super();
    this.quickSettingsItems.push(new CybernetToggle());
  }

  destroy() {
    this.quickSettingsItems.forEach(item => item.destroy());
    super.destroy();
  }
});

export default class CybernetQuickSettingsExtension extends Extension {
  enable() {
    this._indicator = new CybernetIndicator();
    Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
  }

  disable() {
    this._indicator?.destroy();
    this._indicator = null;
  }
}
