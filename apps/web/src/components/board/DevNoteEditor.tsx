import type { Editor } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useGT } from "gt-react";
import { BoldIcon, CodeIcon, ItalicIcon, ListChecksIcon, ListIcon } from "lucide-react";
import { useEffect, useEffectEvent } from "react";

import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";

/**
 * Project Board fork: the Dev Notes editor, on the TipTap kit the composer is built from. A note is
 * stored as the editor's HTML and always loaded back through this schema, so nothing outside it
 * (scripts, styles, unknown tags) ever renders.
 */
const extensions = [
  StarterKit.configure({
    heading: { levels: [3, 4] },
    blockquote: false,
    horizontalRule: false,
    link: {
      openOnClick: false,
      autolink: true,
      HTMLAttributes: { target: "_blank", rel: "noopener noreferrer nofollow" },
    },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
];

/** The same look as the composer's rich text, for headings, lists, tick lists and code. */
const PROSE = "composer-tiptap text-sm [&_a]:text-primary [&_a]:underline";

export function DevNoteEditor(props: {
  /** Read once: the editor owns the text from then on. */
  readonly initialHtml: string;
  readonly onChange: (editor: Editor) => void;
  readonly onReady?: (editor: Editor) => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const editor = useEditor({
    extensions,
    content: props.initialHtml,
    autofocus: props.initialHtml === "" ? "start" : false,
    editorProps: {
      attributes: {
        class: cn(PROSE, "min-h-full px-4 py-3 outline-none"),
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": gt("Note"),
      },
    },
    onUpdate: ({ editor: changed }) => props.onChange(changed),
  });
  const onReady = useEffectEvent((ready: Editor) => props.onReady?.(ready));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the live editor up; under StrictMode the first instance onCreate sees is destroyed
  useEffect(() => {
    if (editor !== null) onReady(editor);
  }, [editor]);
  return (
    <div className={cn("flex min-h-0 flex-col", props.className)}>
      <DevNoteToolbar editor={editor} />
      <EditorContent editor={editor} className="min-h-0 flex-1 overflow-y-auto" />
    </div>
  );
}

function DevNoteToolbar(props: { readonly editor: Editor | null }) {
  const gt = useGT();
  const state = useEditorState({
    editor: props.editor,
    selector: ({ editor }) =>
      editor === null
        ? null
        : {
            bold: editor.isActive("bold"),
            italic: editor.isActive("italic"),
            code: editor.isActive("code"),
            bullet: editor.isActive("bulletList"),
            tasks: editor.isActive("taskList"),
            size: editor.isActive("heading", { level: 3 })
              ? "h3"
              : editor.isActive("heading", { level: 4 })
                ? "h4"
                : "p",
          },
  });
  const editor = props.editor;
  if (editor === null || state === null) return null;
  const sizes = [
    ["p", gt("Normal")],
    ["h3", gt("Heading")],
    ["h4", gt("Subheading")],
  ] as const;
  const mark = (
    label: string,
    active: boolean,
    icon: React.ReactNode,
    run: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>,
  ) => (
    <Button
      size="icon-xs"
      variant={active ? "secondary" : "ghost-muted"}
      aria-label={label}
      aria-pressed={active}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => run(editor.chain().focus()).run()}
    >
      {icon}
    </Button>
  );
  return (
    <div
      role="toolbar"
      aria-label={gt("Formatting")}
      className="flex flex-wrap items-center gap-1 border-b px-3 py-1.5"
    >
      {mark(gt("Bold"), state.bold, <BoldIcon />, (chain) => chain.toggleBold())}
      {mark(gt("Italic"), state.italic, <ItalicIcon />, (chain) => chain.toggleItalic())}
      <div className="w-36 shrink-0">
        <Select
          value={state.size}
          onValueChange={(next) => {
            const chain = editor.chain().focus();
            if (next === "h3") chain.setHeading({ level: 3 }).run();
            else if (next === "h4") chain.setHeading({ level: 4 }).run();
            else chain.setParagraph().run();
          }}
        >
          <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt("Text size")}>
            <SelectValue>{sizes.find(([value]) => value === state.size)?.[1]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {sizes.map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      {mark(gt("List"), state.bullet, <ListIcon />, (chain) => chain.toggleBulletList())}
      {mark(gt("Tick list"), state.tasks, <ListChecksIcon />, (chain) => chain.toggleTaskList())}
      {mark(gt("Code"), state.code, <CodeIcon />, (chain) => chain.toggleCode())}
    </div>
  );
}

/**
 * A pinned note shown in full on a card. It is read-only, but ticking a box edits the note:
 * `onChange` gets the new HTML to save.
 */
export function DevNotePreview(props: {
  readonly html: string;
  readonly onChange?: ((html: string) => void) | undefined;
}) {
  const gt = useGT();
  const editor = useEditor(
    {
      extensions: [
        ...extensions.filter((extension) => extension.name !== "taskItem"),
        TaskItem.configure({
          nested: true,
          // A read-only editor only flips the box; the tick is written into the note here.
          onReadOnlyChecked: (node, checked) => {
            if (props.onChange === undefined || editor === null) return false;
            let at: number | null = null;
            editor.state.doc.descendants((candidate, pos) => {
              if (candidate === node) at = pos;
              return at === null;
            });
            if (at === null) return false;
            editor.view.dispatch(
              editor.state.tr.setNodeMarkup(at, undefined, { ...node.attrs, checked }),
            );
            props.onChange(editor.getHTML());
            return true;
          },
        }),
      ],
      content: props.html,
      editable: false,
      editorProps: {
        attributes: { class: PROSE, "aria-label": gt("Pinned note") },
      },
    },
    [props.html],
  );
  return <EditorContent editor={editor} />;
}
