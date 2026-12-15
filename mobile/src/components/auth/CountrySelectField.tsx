import { useMemo, useState } from 'react';
import { FlatList, Modal, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COUNTRIES } from '@/src/lib/countries';
import { filterCountries } from '@/src/lib/authForm';
import { icon, Press, radius, space, type as typeScale, weight, withAlpha } from '@/src/components/ui';
import { useTheme } from '@/src/providers/theme-provider';

type Labels = {
  /** Libellé du champ (« Pays »). */
  label: string;
  /** Texte affiché tant qu'aucun pays n'est choisi. */
  placeholder: string;
  searchPlaceholder: string;
  noMatch: string;
  close: string;
};

/**
 * Sélecteur de pays : même habillage que les autres champs de l'écran (étiquette
 * posée sur la bordure), cible tactile de 56 px, et une liste filtrable — 27 pays
 * en défilement nu obligeaient à chercher à l'œil.
 */
export function CountrySelectField({
  value,
  onChange,
  labels,
}: {
  value: string;
  onChange: (countryName: string) => void;
  labels: Labels;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const results = useMemo(() => filterCountries(COUNTRIES, query), [query]);
  const selected = COUNTRIES.find((c) => c.name === value);

  // Le filtre ne doit jamais survivre à la fermeture : sinon la liste rouvre
  // filtrée sur une recherche oubliée, pays réel introuvable.
  function close() {
    setOpen(false);
    setQuery('');
  }

  function choose(name: string) {
    onChange(name);
    close();
  }

  return (
    <View>
      <View
        style={{
          position: 'absolute',
          top: -8,
          left: space.md,
          backgroundColor: theme.bg,
          paddingHorizontal: 6,
          zIndex: 1,
        }}
      >
        <Text style={{ color: theme.textMuted, fontSize: typeScale.caption }}>{labels.label}</Text>
      </View>
      <Press
        accessibilityLabel={`${labels.label}${selected ? ` : ${selected.name}` : ''}`}
        onPress={() => setOpen(true)}
        scaleTo={0.99}
        style={{
          minHeight: 56,
          borderWidth: 1,
          borderColor: theme.border,
          borderRadius: radius.lg,
          paddingHorizontal: space.lg,
          justifyContent: 'center',
        }}
      >
        <View style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          {selected ? <Text style={{ fontSize: typeScale.h2 }}>{selected.flag}</Text> : null}
          <Text
            style={{
              flex: 1,
              color: selected ? theme.text : theme.textMuted,
              fontSize: typeScale.title,
              fontWeight: selected ? weight.semibold : weight.regular,
            }}
            numberOfLines={1}
          >
            {selected?.name ?? labels.placeholder}
          </Text>
          <Ionicons name="chevron-down" size={icon.md} color={theme.textMuted} />
        </View>
      </Press>

      <Modal visible={open} animationType="slide" transparent onRequestClose={close}>
        <View style={{ flex: 1, backgroundColor: withAlpha(theme.bg, 0.98), paddingTop: insets.top }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: space.md,
              paddingHorizontal: space.xl,
              paddingVertical: space.md,
            }}
          >
            <Text style={{ flex: 1, color: theme.text, fontSize: typeScale.h2, fontWeight: weight.heavy }}>
              {labels.label}
            </Text>
            <Press accessibilityLabel={labels.close} onPress={close} hitSlop={8}>
              <View style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name="close" size={icon.lg} color={theme.text} />
              </View>
            </Press>
          </View>

          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: space.sm,
              marginHorizontal: space.xl,
              paddingHorizontal: space.md,
              borderWidth: 1,
              borderColor: theme.border,
              borderRadius: radius.md,
              backgroundColor: theme.surface,
            }}
          >
            <Ionicons name="search" size={icon.sm} color={theme.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={labels.searchPlaceholder}
              placeholderTextColor={theme.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel={labels.searchPlaceholder}
              style={{ flex: 1, minHeight: 44, color: theme.text, fontSize: typeScale.title }}
            />
          </View>

          <FlatList
            data={results}
            keyExtractor={(c) => c.code}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingTop: space.md, paddingBottom: space.xxl + insets.bottom }}
            ListEmptyComponent={
              <Text
                style={{
                  color: theme.textMuted,
                  fontSize: typeScale.body,
                  textAlign: 'center',
                  paddingTop: space.xxl,
                }}
              >
                {labels.noMatch}
              </Text>
            }
            renderItem={({ item }) => {
              const active = item.name === value;
              return (
                <Press
                  accessibilityRole="radio"
                  accessibilityLabel={item.name}
                  selected={active}
                  onPress={() => choose(item.name)}
                  scaleTo={0.99}
                  style={{
                    paddingHorizontal: space.xl,
                    backgroundColor: active ? withAlpha(theme.primary, 0.1) : 'transparent',
                  }}
                >
                  <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space.md }}>
                    <Text style={{ fontSize: typeScale.h2 }}>{item.flag}</Text>
                    <Text style={{ flex: 1, color: theme.text, fontSize: typeScale.title }}>{item.name}</Text>
                    {active ? <Ionicons name="checkmark" size={icon.md} color={theme.primary} /> : null}
                  </View>
                </Press>
              );
            }}
          />
        </View>
      </Modal>
    </View>
  );
}
