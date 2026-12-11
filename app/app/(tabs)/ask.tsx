import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError, api } from '../../src/api/client';
import { Banner, Label, Muted, Row } from '../../src/components/ui';
import { useMyLocation } from '../../src/hooks/useData';
import { colors, radius, space } from '../../src/theme';

type Msg = { role: 'user' | 'assistant'; text: string; tools?: string[] };

const SUGGESTIONS = [
  'Metro se airport kaise jaun?',
  'Is Faizabad blocked right now?',
  'Plan a 2 day trip for history lovers',
  'Nearest metro station to F-8?',
];
const TOOL_LABEL: Record<string, string> = {
  list_transit_lines: 'transit lines',
  find_place: 'places',
  find_nearest_station: 'stations',
  plan_transit_journey: 'transit route',
  get_active_incidents: 'live alerts',
  plan_drive_route: 'driving route',
  search_places: 'place search',
  plan_trip: 'trip planner',
};

export default function AskScreen() {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { location } = useMyLocation();
  const list = useRef<FlatList<Msg>>(null);

  const send = async (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    const next = [...messages, { role: 'user' as const, text: t }];
    setMessages(next);
    setInput('');
    setBusy(true);
    setError(null);
    try {
      const res = await api.chat(
        next.map(({ role, text: body }) => ({ role, text: body })),
        location ?? undefined,
      );
      setMessages([...next, { role: 'assistant', text: res.answer, tools: res.tools }]);
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'not_configured'
          ? 'The assistant needs GEMINI_API_KEY on the server.'
          : e instanceof Error
            ? e.message
            : 'Something went wrong',
      );
    } finally {
      setBusy(false);
      setTimeout(() => list.current?.scrollToEnd({ animated: true }), 50);
    }
  };

  const canSend = !busy && !!input.trim();

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.paper }}>
      <View style={styles.head}>
        <Text style={styles.title}>Ask</Text>
        <Muted style={{ fontSize: 12 }}>English, Urdu or Roman Urdu</Muted>
      </View>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <FlatList
          ref={list}
          data={messages}
          keyExtractor={(_, i) => String(i)}
          contentContainerStyle={{ padding: space(4), gap: space(3), flexGrow: 1 }}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <View style={{ marginHorizontal: -space(4), marginTop: space(2) }}>
              <Muted style={{ paddingHorizontal: space(4), lineHeight: 20 }}>
                Metro and bus routes, live road blocks, the way around a closure, or a trip plan.
              </Muted>
              <Label>Try</Label>
              <View style={styles.suggest}>
                {SUGGESTIONS.map((s) => (
                  <Pressable
                    key={s}
                    onPress={() => send(s)}
                    style={({ pressed }) => [styles.suggestRow, pressed && { backgroundColor: colors.paperDeep }]}
                    accessibilityRole="button"
                  >
                    <Text style={styles.suggestText}>{s}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          }
          renderItem={({ item }) =>
            item.role === 'user' ? (
              <View style={styles.me}>
                <Text style={{ color: '#fff', fontSize: 15, lineHeight: 21 }}>{item.text}</Text>
              </View>
            ) : (
              <View style={styles.bot}>
                <Text style={{ color: colors.ink, fontSize: 15, lineHeight: 22 }}>{item.text}</Text>
                {item.tools?.length ? (
                  <Text style={styles.tools}>
                    Checked: {[...new Set(item.tools.map((t) => TOOL_LABEL[t] ?? t))].join(', ')}
                  </Text>
                ) : null}
              </View>
            )
          }
          ListFooterComponent={
            <View style={{ gap: space(2) }}>
              {busy ? (
                <Row>
                  <ActivityIndicator color={colors.brand} />
                  <Muted>Checking routes and alerts…</Muted>
                </Row>
              ) : null}
              {error ? <Banner tone="danger">{error}</Banner> : null}
            </View>
          }
        />
        <View style={styles.composer}>
          <TextInput
            value={input}
            onChangeText={setInput}
            placeholder="Ask about routes, alerts, places…"
            placeholderTextColor={colors.inkSoft}
            style={styles.input}
            onSubmitEditing={() => send(input)}
            returnKeyType="send"
            multiline
          />
          <Pressable
            onPress={() => send(input)}
            disabled={!canSend}
            style={[styles.send, !canSend && { opacity: 0.5 }]}
            accessibilityRole="button"
            accessibilityLabel="Send"
          >
            <Text style={styles.sendText}>Send</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    paddingHorizontal: space(4),
    paddingTop: space(3),
    paddingBottom: space(2.5),
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  title: { fontSize: 20, fontWeight: '800', color: colors.ink },
  suggest: { backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.rule },
  suggestRow: {
    paddingHorizontal: space(4),
    paddingVertical: space(3),
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  suggestText: { color: colors.brand, fontWeight: '600', fontSize: 15 },
  me: {
    alignSelf: 'flex-end',
    maxWidth: '86%',
    backgroundColor: colors.ink,
    borderRadius: radius.md,
    paddingHorizontal: space(3),
    paddingVertical: space(2.25),
  },
  bot: {
    alignSelf: 'flex-start',
    maxWidth: '92%',
    borderLeftWidth: 3,
    borderLeftColor: colors.brand,
    paddingLeft: space(3),
  },
  tools: { marginTop: space(1.5), fontSize: 12, color: colors.inkSoft },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space(2),
    paddingHorizontal: space(3),
    paddingVertical: space(2.5),
    borderTopWidth: 1,
    borderTopColor: colors.rule,
    backgroundColor: colors.surface,
  },
  input: {
    flex: 1,
    maxHeight: 110,
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.rule,
    borderRadius: radius.md,
    paddingHorizontal: space(3),
    paddingVertical: space(2.5),
    fontSize: 15,
    color: colors.ink,
  },
  send: {
    backgroundColor: colors.brand,
    borderRadius: radius.md,
    paddingHorizontal: space(4),
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendText: { color: '#fff', fontWeight: '700', fontSize: 15 },
});
