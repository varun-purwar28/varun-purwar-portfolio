import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatStatus, UIMessage } from "ai";
import { motion } from "framer-motion";
import { MessageCircle, RotateCcw, ShieldCheck } from "lucide-react";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@/components/ai-elements/message";
import {
  PromptInput,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@/components/ai-elements/prompt-input";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

type PortfolioMessage = Pick<UIMessage, "id" | "role" | "parts">;

type ChatEvent = {
  delta?: string;
  error?: string;
};

const quickPrompts = [
  "What projects has Varun worked on?",
  "Which certificates has Varun earned?",
  "What can you help me with?",
];

const getMessageText = (message: PortfolioMessage) =>
  message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");

const getFriendlyError = (status: number) => {
  if (status === 401 || status === 403) {
    return "The assistant service rejected its connection. Please try again later.";
  }
  if (status === 429) {
    return "The assistant is busy right now. Please try again in a little while.";
  }
  if (status === 400) {
    return "I couldn’t use that request. Please try asking it a different way.";
  }
  return "I couldn’t get a reply just now. Please try again.";
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const PortfolioChatbot = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<PortfolioMessage[]>([]);
  const [status, setStatus] = useState<ChatStatus>("ready");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const activeRequestRef = useRef<AbortController | null>(null);

  const focusComposer = useCallback(() => {
    requestAnimationFrame(() => {
      panelRef.current?.querySelector("textarea")?.focus();
    });
  }, []);

  useEffect(() => {
    if (isOpen) {
      focusComposer();
    }
  }, [focusComposer, isOpen]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setIsOpen(nextOpen);
      setErrorMessage(null);
      if (!nextOpen) {
        activeRequestRef.current?.abort();
        activeRequestRef.current = null;
        setMessages([]);
        setStatus("ready");
      }
    },
    [],
  );

  const clearConversation = useCallback(() => {
    activeRequestRef.current?.abort();
    activeRequestRef.current = null;
    setMessages([]);
    setErrorMessage(null);
    setStatus("ready");
    focusComposer();
  }, [focusComposer]);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || status === "submitted" || status === "streaming") {
        return;
      }

      const userMessage: PortfolioMessage = {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text }],
      };
      const assistantMessage: PortfolioMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        parts: [{ type: "text", text: "" }],
      };
      const historyForRequest = [...messages, userMessage].map((message) => ({
        role: message.role,
        content: getMessageText(message),
      }));
      const controller = new AbortController();

      activeRequestRef.current = controller;
      setErrorMessage(null);
      setMessages((current) => [...current, userMessage, assistantMessage]);
      setStatus("submitted");
      focusComposer();

      const appendAssistantText = (delta: string) => {
        setMessages((current) =>
          current.map((message) => {
            if (message.id !== assistantMessage.id) {
              return message;
            }
            return {
              ...message,
              parts: [{ type: "text", text: getMessageText(message) + delta }],
            };
          }),
        );
      };

      try {
        const projectId = import.meta.env.VITE_SUPABASE_PROJECT_ID;
        const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
        if (!projectId || !publishableKey) {
          throw new Error("The assistant service is not configured.");
        }

        const response = await fetch(
          `https://${projectId}.supabase.co/functions/v1/portfolio-chat`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              apikey: publishableKey,
            },
            body: JSON.stringify({ messages: historyForRequest }),
            signal: controller.signal,
          },
        );

        if (!response.ok) {
          throw new Error(getFriendlyError(response.status));
        }

        if (!response.body) {
          throw new Error("The assistant returned an empty response.");
        }

        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.includes("text/event-stream")) {
          const payload: unknown = await response.json();
          const choices = isRecord(payload) ? payload.choices : undefined;
          const firstChoice = Array.isArray(choices) ? choices[0] : undefined;
          const message = isRecord(firstChoice) ? firstChoice.message : undefined;
          const content = isRecord(message) ? message.content : undefined;
          if (typeof content !== "string" || !content) {
            throw new Error("The assistant returned an empty response.");
          }
          setStatus("streaming");
          appendAssistantText(content);
          setStatus("ready");
          return;
        }

        setStatus("streaming");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let receivedText = false;

        const readFrame = (frame: string) => {
          const lines = frame.split(/\r?\n/);
          const eventName = lines
            .find((line) => line.startsWith("event:"))
            ?.slice(6)
            .trim();
          const data = lines
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");

          if (!data || data === "[DONE]") {
            return;
          }
          if (eventName === "error") {
            throw new Error("The assistant stream ended unexpectedly.");
          }

          let event: unknown;
          try {
            event = JSON.parse(data);
          } catch {
            return;
          }
          if (!isRecord(event)) {
            return;
          }
          if (typeof event.error === "string") {
            throw new Error("The assistant stream ended unexpectedly.");
          }
          if (typeof event.delta === "string" && event.delta.length > 0) {
            receivedText = true;
            appendAssistantText(event.delta);
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          buffer += decoder.decode(value, { stream: !done });

          let separator = /\r?\n\r?\n/.exec(buffer);
          while (separator) {
            const frame = buffer.slice(0, separator.index);
            buffer = buffer.slice(separator.index + separator[0].length);
            readFrame(frame);
            separator = /\r?\n\r?\n/.exec(buffer);
          }

          if (done) {
            break;
          }
        }

        if (buffer.trim()) {
          readFrame(buffer);
        }
        if (!receivedText) {
          throw new Error("The assistant returned an empty response.");
        }
        setStatus("ready");
      } catch (error) {
        if (controller.signal.aborted) {
          setStatus("ready");
          setErrorMessage("Response stopped.");
          throw new Error("Response stopped.");
        }
        const message =
          error instanceof Error
            ? error.message
            : "I couldn’t get a reply just now. Please try again.";
        setStatus("error");
        setErrorMessage(message);
        throw error;
      } finally {
        if (activeRequestRef.current === controller) {
          activeRequestRef.current = null;
        }
        focusComposer();
      }
    },
    [focusComposer, messages, status],
  );

  const handleSubmit = useCallback(
    ({ text }: { text: string }) => sendMessage(text),
    [sendMessage],
  );

  const stopGeneration = useCallback(() => {
    activeRequestRef.current?.abort();
  }, []);

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <motion.div
        className="fixed bottom-6 right-6 z-40"
        whileHover={{ scale: 1.03 }}
        whileTap={{ scale: 0.97 }}
        transition={{ duration: 0.18 }}
      >
        <DialogTrigger asChild>
          <Button
            className="h-12 rounded-full px-5 shadow-elegant"
            size="lg"
            type="button"
          >
            <MessageCircle aria-hidden="true" className="size-5" />
            Ask Varun’s assistant
          </Button>
        </DialogTrigger>
      </motion.div>

      <DialogContent
        ref={panelRef}
        className="!left-auto !top-auto right-3 bottom-3 flex h-[min(38rem,calc(100dvh-1.5rem))] w-[calc(100vw-1.5rem)] max-w-[26rem] !translate-x-0 !translate-y-0 flex-col gap-0 overflow-hidden rounded-lg border bg-card p-0 shadow-elegant sm:right-6 sm:bottom-6"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusComposer();
        }}
      >
        <DialogHeader className="flex-row items-center gap-3 border-b px-4 py-3 text-left">
          <div className="grid size-10 shrink-0 place-items-center rounded-md bg-primary font-semibold text-primary-foreground">
            VP
          </div>
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-base">Varun Purwar</DialogTitle>
            <DialogDescription>Portfolio assistant</DialogDescription>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                aria-label="Chat messages are not saved"
                className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground"
                tabIndex={0}
              >
                <ShieldCheck aria-hidden="true" className="size-4" />
              </span>
            </TooltipTrigger>
            <TooltipContent>Messages clear when this chat closes.</TooltipContent>
          </Tooltip>
          <Button
            aria-label="Clear chat"
            className="shrink-0"
            onClick={clearConversation}
            size="sm"
            title="Clear chat"
            type="button"
            variant="ghost"
          >
            <RotateCcw aria-hidden="true" className="size-4" />
            Clear
          </Button>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col">
          <Conversation className="min-h-0 flex-1 overflow-y-auto">
            <ConversationContent className="min-h-full gap-4 p-4">
              {messages.length === 0 ? (
                <ConversationEmptyState className="min-h-full p-2">
                  <div className="flex min-h-full flex-col items-center justify-center gap-4 text-center">
                    <div className="grid size-12 place-items-center rounded-full bg-primary/10 text-primary">
                      <MessageCircle aria-hidden="true" className="size-6" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium text-foreground">
                        What would you like to know?
                      </p>
                      <p className="text-sm text-muted-foreground">
                        Ask about Varun’s work or bring a general question.
                      </p>
                    </div>
                    <div className="flex flex-wrap justify-center gap-2">
                      {quickPrompts.map((prompt) => (
                        <Button
                          key={prompt}
                          className="h-auto whitespace-normal text-left"
                          onClick={() => {
                            void sendMessage(prompt).catch(() => undefined);
                          }}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          {prompt}
                        </Button>
                      ))}
                    </div>
                  </div>
                </ConversationEmptyState>
              ) : (
                messages.map((message) => {
                  const text = getMessageText(message);
                  return (
                    <Message key={message.id} from={message.role}>
                      <MessageContent className="max-w-[92%] break-words">
                        {message.role === "assistant" ? (
                          text ? (
                            <MessageResponse
                              isAnimating={status === "streaming"}
                            >
                              {text}
                            </MessageResponse>
                          ) : status === "submitted" || status === "streaming" ? (
                            <Shimmer className="text-sm [--color-background:hsl(var(--background))] [--color-muted-foreground:hsl(var(--muted-foreground))]">
                              Thinking
                            </Shimmer>
                          ) : null
                        ) : (
                          <p className="whitespace-pre-wrap break-words">{text}</p>
                        )}
                      </MessageContent>
                    </Message>
                  );
                })
              )}
            </ConversationContent>
            <ConversationScrollButton aria-label="Scroll to latest message" />
          </Conversation>

          {errorMessage && (
            <p
              aria-live="polite"
              className="px-4 pb-2 text-sm text-destructive"
              role="status"
            >
              {errorMessage}
            </p>
          )}

          <div className="border-t p-3">
            <PromptInput
              onSubmit={handleSubmit}
              onChange={() => {
                if (errorMessage) {
                  setErrorMessage(null);
                  setStatus("ready");
                }
              }}
            >
              <PromptInputTextarea
                aria-label="Message Varun’s assistant"
                className="max-h-28 min-h-12 px-3"
                onChange={() => {
                  if (errorMessage) {
                    setErrorMessage(null);
                    setStatus("ready");
                  }
                }}
                placeholder="Ask a question…"
              />
              <PromptInputFooter className="justify-end px-2 pb-2">
                <PromptInputSubmit
                  aria-label={status === "submitted" || status === "streaming" ? "Stop response" : "Send message"}
                  disabled={status === "error"}
                  onStop={stopGeneration}
                  status={status}
                />
              </PromptInputFooter>
            </PromptInput>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default PortfolioChatbot;