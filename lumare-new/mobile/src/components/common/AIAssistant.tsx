/**
 * AI Assistant — persistent chat bubble, context-aware, on every screen.
 * Powered by the /api/orchestrator/query endpoint (Claude).
 */
"use client";
import React, { useState, useRef, useCallback } from "react";
import {
  View, Text, TextInput, TouchableOpacity, ScrollView,
  KeyboardAvoidingView, Platform, StyleSheet, Modal, Animated,
} from "react-native";
import * as Haptics from "expo-haptics";
import { apiFetch } from "@api";
import { colors, spacing, radius, typography } from "@theme";

interface Message {
  role: "user" | "assistant";
  text: string;
  timestamp: Date;
}

interface Props {
  context?: string; // "home" | "markets" | "intel:NVDA" | "macro" | "profile"
}

const SUGGESTED_PROMPTS: Record<string, string[]> = {
  home:    ["What's the current regime?", "How's my portfolio doing?", "What's the top signal today?"],
  markets: ["Best options play right now?", "What's unusual in options flow?", "Show me high-score calls"],
  macro:   ["Explain the current yield curve", "FOMC playbook for today?", "Yield Compass reading?"],
  profile: ["What's my risk exposure?", "How has the bot performed?", "What should I improve?"],
};

function getContextPrompts(context: string): string[] {
  const base = context.split(":")[0];
  if (base === "intel") {
    const sym = context.split(":")[1] ?? "";
    return [`Run Intel on ${sym}`, `Best trade setup for ${sym}?`, `Is ${sym} a buy right now?`];
  }
  return SUGGESTED_PROMPTS[base] ?? ["What's the market regime?", "Best trade today?", "Show my risk metrics"];
}

export function AIAssistant({ context = "home" }: Props) {
  const [open, setOpen]         = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput]       = useState("");
  const [loading, setLoading]   = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const scaleAnim = useRef(new Animated.Value(1)).current;

  const pulseBtn = () => {
    Animated.sequence([
      Animated.timing(scaleAnim, { toValue: 1.15, duration: 100, useNativeDriver: true }),
      Animated.timing(scaleAnim, { toValue: 1,    duration: 100, useNativeDriver: true }),
    ]).start();
  };

  const send = useCallback(async (text: string) => {
    if (!text.trim()) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

    const userMsg: Message = { role: "user", text, timestamp: new Date() };
    setMessages(prev => [...prev, userMsg]);
    setInput("");
    setLoading(true);

    try {
      const r = await apiFetch<any>("/api/orchestrator/query", {
        method: "POST",
        body: JSON.stringify({
          query: text,
          context: { screen: context, timestamp: new Date().toISOString() },
        }),
      });

      const reply = r?.blocks?.[0]?.data?.text
        ?? r?.blocks?.[0]?.data?.content
        ?? "I'm analyzing that for you. Try asking about regime, signals, or specific tickers.";

      setMessages(prev => [...prev, { role: "assistant", text: reply, timestamp: new Date() }]);
    } catch {
      setMessages(prev => [...prev, {
        role: "assistant",
        text: "Connection issue — Railway backend may be waking up. Try again in a moment.",
        timestamp: new Date()
      }]);
    }

    setLoading(false);
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);
  }, [context]);

  const suggested = getContextPrompts(context);

  return (
    <>
      {/* Persistent bubble */}
      <Animated.View style={[styles.bubble, { transform: [{ scale: scaleAnim }] }]}>
        <TouchableOpacity
          onPress={() => { pulseBtn(); Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); setOpen(true); }}
          style={styles.bubbleBtn}
        >
          <Text style={styles.bubbleIcon}>✦</Text>
          {!open && <View style={styles.bubbleDot} />}
        </TouchableOpacity>
      </Animated.View>

      {/* Chat modal */}
      <Modal visible={open} animationType="slide" transparent presentationStyle="pageSheet"
        onRequestClose={() => setOpen(false)}>
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <View style={styles.modal}>
            {/* Header */}
            <View style={styles.modalHeader}>
              <View style={styles.handle} />
              <View style={styles.modalTitleRow}>
                <Text style={styles.modalTitle}>Ask Lumare</Text>
                <Text style={styles.modalContext}>{context}</Text>
                <TouchableOpacity onPress={() => setOpen(false)}>
                  <Text style={styles.closeText}>Done</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Messages */}
            <ScrollView
              ref={scrollRef}
              style={styles.messages}
              contentContainerStyle={{ padding: spacing.md, paddingBottom: spacing.xl }}
              showsVerticalScrollIndicator={false}
            >
              {messages.length === 0 && (
                <View style={styles.emptyState}>
                  <Text style={styles.emptyTitle}>Lumare AI</Text>
                  <Text style={styles.emptySubtitle}>
                    Context-aware analysis. Ask anything about markets, signals, or your portfolio.
                  </Text>
                  <View style={styles.suggestedList}>
                    {suggested.map((s, i) => (
                      <TouchableOpacity key={i} onPress={() => send(s)} style={styles.suggestedBtn}>
                        <Text style={styles.suggestedText}>{s}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              )}

              {messages.map((m, i) => (
                <View key={i} style={[styles.message,
                  m.role === "user" ? styles.messageUser : styles.messageAssistant]}>
                  {m.role === "assistant" && (
                    <Text style={styles.assistantLabel}>Lumare AI</Text>
                  )}
                  <Text style={[styles.messageText,
                    m.role === "user" ? styles.messageTextUser : styles.messageTextAssistant]}>
                    {m.text}
                  </Text>
                </View>
              ))}

              {loading && (
                <View style={styles.messageAssistant}>
                  <Text style={styles.assistantLabel}>Lumare AI</Text>
                  <View style={styles.typingIndicator}>
                    <Text style={styles.typingDot}>•</Text>
                    <Text style={styles.typingDot}>•</Text>
                    <Text style={styles.typingDot}>•</Text>
                  </View>
                </View>
              )}
            </ScrollView>

            {/* Input */}
            <View style={styles.inputRow}>
              <TextInput
                value={input}
                onChangeText={setInput}
                onSubmitEditing={() => send(input)}
                placeholder="Ask about regime, signals, options..."
                placeholderTextColor={colors.textTertiary}
                style={styles.input}
                multiline
                returnKeyType="send"
              />
              <TouchableOpacity
                onPress={() => send(input)}
                disabled={!input.trim() || loading}
                style={[styles.sendBtn, (!input.trim() || loading) && { opacity: 0.4 }]}
              >
                <Text style={styles.sendIcon}>↑</Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  bubble: { position: "absolute", bottom: 96, right: spacing.lg, zIndex: 999 },
  bubbleBtn: { width: 52, height: 52, borderRadius: 26,
    backgroundColor: colors.bgElevated, borderWidth: 1.5,
    borderColor: colors.profit + "50", alignItems: "center",
    justifyContent: "center", shadowColor: colors.profit,
    shadowOpacity: 0.3, shadowRadius: 8, elevation: 8 },
  bubbleIcon: { fontSize: 20, color: colors.profit },
  bubbleDot: { position: "absolute", top: 6, right: 6, width: 8, height: 8,
    borderRadius: 4, backgroundColor: colors.profit, borderWidth: 1.5,
    borderColor: colors.bgSecondary },

  modal: { flex: 1, backgroundColor: colors.bgSecondary,
    borderTopLeftRadius: radius.xxl, borderTopRightRadius: radius.xxl,
    overflow: "hidden" },
  modalHeader: { paddingTop: spacing.sm },
  handle: { width: 40, height: 4, backgroundColor: colors.bgElevated, borderRadius: 2,
    alignSelf: "center", marginBottom: spacing.sm },
  modalTitleRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border },
  modalTitle: { fontFamily: typography.heading, fontSize: 18, color: colors.textPrimary, flex: 1 },
  modalContext:{ fontFamily: typography.mono, fontSize: 9, color: colors.textTertiary,
    marginRight: spacing.md, letterSpacing: 1 },
  closeText: { fontFamily: typography.headingMd, fontSize: 14, color: colors.profit },

  messages: { flex: 1 },
  emptyState: { paddingVertical: spacing.xxl, alignItems: "center" },
  emptyTitle: { fontFamily: typography.heading, fontSize: 22, color: colors.textPrimary,
    marginBottom: spacing.sm },
  emptySubtitle: { fontFamily: typography.body, fontSize: 13, color: colors.textSecondary,
    textAlign: "center", lineHeight: 20, marginBottom: spacing.xl,
    paddingHorizontal: spacing.xxl },
  suggestedList: { gap: spacing.sm, width: "100%", paddingHorizontal: spacing.lg },
  suggestedBtn: { backgroundColor: colors.bgPrimary, borderRadius: radius.lg,
    padding: spacing.md, borderWidth: 1, borderColor: colors.border },
  suggestedText: { fontFamily: typography.body, fontSize: 13, color: colors.textSecondary },

  message: { marginBottom: spacing.md },
  messageUser: { alignItems: "flex-end" },
  messageAssistant: { alignItems: "flex-start" },
  assistantLabel: { fontFamily: typography.mono, fontSize: 9, color: colors.profit,
    letterSpacing: 1, marginBottom: spacing.xs },
  messageText: { maxWidth: "85%", fontFamily: typography.body, fontSize: 14,
    lineHeight: 20, borderRadius: radius.lg, padding: spacing.md },
  messageTextUser: { backgroundColor: colors.profit + "20", color: colors.textPrimary,
    borderBottomRightRadius: 4 },
  messageTextAssistant: { backgroundColor: colors.bgPrimary, color: colors.textSecondary,
    borderBottomLeftRadius: 4, borderWidth: 1, borderColor: colors.border },

  typingIndicator: { flexDirection: "row", gap: 4, paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md },
  typingDot: { fontSize: 16, color: colors.textTertiary },

  inputRow: { flexDirection: "row", gap: spacing.sm, padding: spacing.md,
    borderTopWidth: 1, borderTopColor: colors.border,
    paddingBottom: Platform.OS === "ios" ? spacing.xxl : spacing.md },
  input: { flex: 1, fontFamily: typography.body, fontSize: 14, color: colors.textPrimary,
    backgroundColor: colors.bgPrimary, borderRadius: radius.xl,
    paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
    borderWidth: 1, borderColor: colors.border, maxHeight: 100 },
  sendBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.profit + "20",
    borderWidth: 1, borderColor: colors.profit + "40", alignItems: "center",
    justifyContent: "center", alignSelf: "flex-end" },
  sendIcon: { fontSize: 16, color: colors.profit, fontWeight: "700" },
});
