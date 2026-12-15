export { ScreenErrorBoundary as ErrorBoundary } from '@/src/components/ScreenErrorBoundary';
import { useEffect, useRef, useState } from 'react';
import { FlatList, Text, useWindowDimensions, View, type ViewToken } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { swallow } from '@/src/lib/report';
import {
  Button,
  FadeIn,
  Press,
  radius,
  space,
  type as typeScale,
  weight,
  withAlpha,
  type IoniconName,
} from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

export const ONBOARDING_KEY = 'mikrolan:onboarding_done';

interface Step {
  icon: IoniconName;
  /** Clé de la couleur d'accent dans le thème, résolue au rendu. */
  accent: 'primary' | 'secondary' | 'success' | 'gold';
  titleKey: string;
  descKey: string;
}

// Un accent par étape, pris dans les jetons du thème : les quatre hex codés en
// dur ne suivaient ni le mode clair ni le mode sombre.
const STEPS: Step[] = [
  { icon: 'wifi-outline', accent: 'secondary', titleKey: 'onboarding.step1Title', descKey: 'onboarding.step1Desc' },
  {
    icon: 'hardware-chip-outline',
    accent: 'success',
    titleKey: 'onboarding.step2Title',
    descKey: 'onboarding.step2Desc',
  },
  { icon: 'ticket-outline', accent: 'gold', titleKey: 'onboarding.step3Title', descKey: 'onboarding.step3Desc' },
  { icon: 'analytics-outline', accent: 'primary', titleKey: 'onboarding.step4Title', descKey: 'onboarding.step4Desc' },
];

export default function OnboardingScreen() {
  const theme = useTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // Largeur lue au rendu, pas au chargement du module : une rotation décalait
  // les pages d'un demi-écran.
  const { width } = useWindowDimensions();
  const [currentIndex, setCurrentIndex] = useState(0);
  const flatListRef = useRef<FlatList<Step>>(null);

  // Les pages suivent la nouvelle largeur, mais pas le scroll déjà posé : sans
  // ce recalage, une rotation laisse deux demi-pages à l'écran.
  useEffect(() => {
    flatListRef.current?.scrollToOffset({ offset: width * currentIndex, animated: false });
  }, [width, currentIndex]);

  const accentOf = (step: Step): string =>
    step.accent === 'secondary'
      ? theme.secondary
      : step.accent === 'success'
        ? theme.success
        : step.accent === 'gold'
          ? theme.gold
          : theme.primary;

  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    if (viewableItems.length > 0 && viewableItems[0].index != null) {
      setCurrentIndex(viewableItems[0].index);
    }
  }).current;

  async function finish() {
    // Un échec d'écriture ne doit pas retenir l'utilisateur sur l'accueil :
    // au pire l'introduction se représentera au prochain démarrage.
    await AsyncStorage.setItem(ONBOARDING_KEY, '1').catch(swallow('onboarding.persist'));
    router.replace('/(tabs)');
  }

  function next() {
    if (currentIndex < STEPS.length - 1) {
      flatListRef.current?.scrollToIndex({ index: currentIndex + 1, animated: true });
    } else {
      void finish();
    }
  }

  const isLast = currentIndex === STEPS.length - 1;

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg, paddingTop: insets.top, paddingBottom: insets.bottom }}>
      {/* « Passer » : cible de 44 px, pas 36. */}
      <View style={{ alignItems: 'flex-end', paddingHorizontal: space.lg }}>
        <Press accessibilityLabel={t('onboarding.skip')} onPress={() => void finish()}>
          <View style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md }}>
            <Text style={{ color: theme.textMuted, fontSize: typeScale.body, fontWeight: weight.semibold }}>
              {t('onboarding.skip')}
            </Text>
          </View>
        </Press>
      </View>

      <FlatList
        ref={flatListRef}
        data={STEPS}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={{ viewAreaCoveragePercentThreshold: 50 }}
        keyExtractor={(s) => s.titleKey}
        getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
        renderItem={({ item }) => {
          const accent = accentOf(item);
          return (
            <View
              style={{
                width,
                flex: 1,
                justifyContent: 'center',
                alignItems: 'center',
                paddingHorizontal: space.xxxl,
              }}
            >
              <FadeIn>
                <View style={{ alignItems: 'center', gap: space.xxl }}>
                  <View
                    style={{
                      width: 96,
                      height: 96,
                      borderRadius: radius.xl,
                      backgroundColor: withAlpha(accent, 0.13),
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Ionicons name={item.icon} size={44} color={accent} />
                  </View>
                  <Text
                    style={{
                      color: theme.text,
                      fontSize: typeScale.h1,
                      fontWeight: weight.heavy,
                      textAlign: 'center',
                      lineHeight: 32,
                    }}
                  >
                    {t(item.titleKey)}
                  </Text>
                  <Text
                    style={{
                      color: theme.textMuted,
                      fontSize: typeScale.bodyLg,
                      textAlign: 'center',
                      lineHeight: 24,
                      maxWidth: 300,
                    }}
                  >
                    {t(item.descKey)}
                  </Text>
                </View>
              </FadeIn>
            </View>
          );
        }}
      />

      <View style={{ paddingHorizontal: space.xxl, paddingBottom: space.xxl, gap: space.lg }}>
        {/* La progression se lit, elle ne se devine plus : les puces ne changent
            plus de couleur à chaque étape (bruit décoratif) et le rang est écrit. */}
        <View style={{ alignItems: 'center', gap: space.sm }}>
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            {STEPS.map((step, i) => (
              <View
                key={step.titleKey}
                style={{
                  width: i === currentIndex ? 24 : 8,
                  height: 8,
                  borderRadius: radius.xs,
                  backgroundColor: i === currentIndex ? theme.primary : withAlpha(theme.textMuted, 0.2),
                }}
              />
            ))}
          </View>
          <Text accessibilityRole="text" style={{ color: theme.textMuted, fontSize: typeScale.caption }}>
            {t('onboarding.progress', { current: currentIndex + 1, total: STEPS.length })}
          </Text>
        </View>

        <Button title={isLast ? t('onboarding.getStarted') : t('onboarding.next')} onPress={next} />
      </View>
    </View>
  );
}
