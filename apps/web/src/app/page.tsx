'use client';

import { useVeilStore } from '@/lib/store';
import { WelcomeScreen } from '@/components/WelcomeScreen';
import { PrivacyScreen } from '@/components/PrivacyScreen';
import { PhrasesScreen } from '@/components/PhrasesScreen';
import { ShareScreen } from '@/components/ShareScreen';
import { ConfigureScreen } from '@/components/ConfigureScreen';
import { ArmedScreen } from '@/components/ArmedScreen';
import { SettingsScreen } from '@/components/SettingsScreen';

const screens = {
  welcome: WelcomeScreen,
  privacy: PrivacyScreen,
  phrases: PhrasesScreen,
  share: ShareScreen,
  configure: ConfigureScreen,
  armed: ArmedScreen,
  settings: SettingsScreen,
} as const;

export default function Home() {
  const currentScreen = useVeilStore((s) => s.currentScreen);
  const Screen = screens[currentScreen] || WelcomeScreen;

  return (
    <main>
      <div key={currentScreen} className="screen-transition">
        <Screen />
      </div>
    </main>
  );
}
