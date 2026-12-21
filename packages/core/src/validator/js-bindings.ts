import { parse, type ParserPlugin } from "@babel/parser";
import { getBindingIdentifiers, type Node, traverse, isReferenced } from "@babel/types";
import { canonicalSymbol, type LookupSymbol, type SymbolSpan } from "./code-symbols.js";

function staticName(node: Node, computed = false): string | undefined {
  if (node.type === "StringLiteral") return node.value;
  if (!computed && node.type === "Identifier") return node.name;
  return undefined;
}

function span(node: Node): SymbolSpan {
  let body =
    node.type === "FunctionDeclaration" ||
    node.type === "ClassDeclaration" ||
    node.type === "ClassMethod" ||
    node.type === "ObjectMethod" ||
    node.type === "ClassExpression"
      ? node.body
      : node.type === "VariableDeclarator"
        ? node.init
        : node.type === "ClassProperty" || node.type === "ObjectProperty"
          ? node.value
          : undefined;
  while (body?.type === "TSAsExpression" || body?.type === "TSSatisfiesExpression")
    body = body.expression;
  const callable =
    body?.type === "ArrowFunctionExpression" || body?.type === "FunctionExpression"
      ? body
      : undefined;
  const range = callable ? callable.body : body;
  return {
    start: node.start!,
    end: node.end!,
    line: node.loc!.start.line,
    ...(range && { bodyStart: range.start!, bodyEnd: range.end! }),
    ...(!callable &&
      (node.type === "VariableDeclarator" ||
        node.type === "ClassProperty" ||
        node.type === "ObjectProperty") && { initializer: true }),
  };
}

export function parseBindings(file: string, source: string): LookupSymbol {
  const plugins: ParserPlugin[] = ["decorators"];
  if (/\.[cm]?tsx?$/i.test(file))
    plugins.push(["typescript", { dts: /\.d\.[cm]?ts$/i.test(file) }]);
  if (/\.(?:[cm]?js|[cm]?[jt]sx)$/i.test(file)) plugins.push("jsx");
  let ast: ReturnType<typeof parse>;
  try {
    ast = parse(source, {
      sourceType: "unambiguous",
      plugins,
      allowReturnOutsideFunction: true,
      attachComment: false,
    });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return () => ({ status: "unverified", message: `cannot parse source: ${error.message}` });
  }
  const definitions = new Map<string, SymbolSpan[]>();
  const entries = new Map<string, SymbolSpan[]>();
  const localExports = new Map<SymbolSpan, string>();
  const shadowed = new Set<string>();
  const imports = new Map<string, string>();
  let references: Set<string> | undefined;
  let wildcard = false;
  function add(name: string | undefined, node: Node, table = definitions, context?: string) {
    if (!name) return;
    const all = table.get(name) ?? [];
    all.push({ ...span(node), context });
    table.set(name, all);
    if (table !== entries) return;
    const item = all[all.length - 1]!;
    if (node.type === "ExportSpecifier" && !context) localExports.set(item, node.local.name);
    if (node.type === "ObjectProperty" && node.value.type === "Identifier")
      localExports.set(item, node.value.name);
    if (node.type === "AssignmentExpression" && node.right.type === "Identifier")
      localExports.set(item, node.right.name);
  }
  function members(owner: string | undefined, items: readonly Node[]) {
    for (const item of items) {
      if (!("key" in item)) continue;
      const key = staticName(item.key, "computed" in item && item.computed);
      if (!key) continue;
      if (!owner) add(key, item, entries);
      else if (
        item.type !== "ObjectProperty" ||
        item.value.type === "FunctionExpression" ||
        item.value.type === "ArrowFunctionExpression"
      )
        add(key, item);
      if (owner) add(`${owner}#${key}`, item);
    }
  }
  function isRequire(node: Node | undefined | null): boolean {
    return (
      node?.type === "CallExpression" &&
      node.callee.type === "Identifier" &&
      node.callee.name === "require"
    );
  }
  function exportedValue(value: Node) {
    if (value.type === "ObjectExpression") {
      members(undefined, value.properties);
      for (const property of value.properties) {
        if (property.type === "SpreadElement") {
          wildcard = true;
          for (const name of entries.keys()) shadowed.add(name);
        } else {
          const name = staticName(property.key, property.computed);
          if (name) shadowed.delete(name);
        }
      }
    } else if (value.type === "FunctionExpression" || value.type === "ClassExpression") {
      add(value.id?.name, value);
      if (value.type === "ClassExpression") members(value.id?.name, value.body.body);
    } else if (isRequire(value)) wildcard = true;
  }
  for (const statement of ast.program.body) {
    if (statement.type === "ImportDeclaration") {
      for (const spec of statement.specifiers)
        imports.set(
          spec.local.name,
          JSON.stringify([statement.source.value, source.slice(spec.start!, spec.end!)]),
        );
      continue;
    }
    if (statement.type === "TSExportAssignment") exportedValue(statement.expression);
    if (statement.type === "ExportDefaultDeclaration") exportedValue(statement.declaration);
    if (statement.type === "ExportAllDeclaration") {
      wildcard = true;
      continue;
    }
    if (statement.type === "ExportNamedDeclaration") {
      for (const spec of statement.specifiers) {
        add(
          staticName(spec.exported),
          spec,
          entries,
          statement.source
            ? JSON.stringify([statement.exportKind, statement.source.value])
            : undefined,
        );
      }
    }
    const node =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;
    if (!node) continue;
    const context = statement === node ? "local" : statement.type;
    switch (node.type) {
      case "FunctionDeclaration":
      case "TSDeclareFunction":
        add(node.id?.name, node, definitions, context);
        break;
      case "TSModuleDeclaration":
        add(staticName(node.id), node, definitions, context);
        break;
      case "TSEnumDeclaration":
        add(node.id.name, node, definitions, context);
        for (const member of node.members) {
          const key = staticName(member.id);
          if (key) add(`${node.id.name}#${key}`, member);
        }
        break;
      case "ClassDeclaration":
        add(node.id?.name, node, definitions, context);
        members(node.id?.name, node.body.body);
        break;
      case "TSInterfaceDeclaration":
        add(node.id.name, node, definitions, context);
        members(node.id.name, node.body.body);
        break;
      case "TSTypeAliasDeclaration":
        add(node.id.name, node, definitions, context);
        if (node.typeAnnotation.type === "TSTypeLiteral")
          members(node.id.name, node.typeAnnotation.members);
        break;
      case "VariableDeclaration":
        for (const decl of node.declarations) {
          for (const name of Object.keys(getBindingIdentifiers(decl.id))) {
            if (isRequire(decl.init)) imports.set(name, source.slice(decl.start!, decl.end!));
            else add(name, decl, definitions, `${context}:${node.kind}`);
          }
          if (decl.id.type !== "Identifier") continue;
          let init = decl.init;
          while (init?.type === "TSAsExpression" || init?.type === "TSSatisfiesExpression")
            init = init.expression;
          if (init?.type === "ObjectExpression") members(decl.id.name, init.properties);
          if (init?.type === "ClassExpression") members(decl.id.name, init.body.body);
        }
        break;
      case "ExpressionStatement": {
        const expr = node.expression;
        if (
          expr.type === "AssignmentExpression" &&
          expr.left.type === "Identifier" &&
          definitions.has(expr.left.name)
        ) {
          add(expr.left.name, expr);
          break;
        }
        if (
          expr.type !== "AssignmentExpression" ||
          expr.operator !== "=" ||
          expr.left.type !== "MemberExpression"
        )
          break;
        const { object, property, computed } = expr.left;
        const name = staticName(property, computed);
        if (!name) break;
        if (object.type === "Identifier") {
          if (object.name === "exports") add(name, expr, entries);
          else if (object.name === "module" && name === "exports") exportedValue(expr.right);
          else add(`${object.name}#${name}`, expr);
        } else if (object.type === "MemberExpression" && object.object.type === "Identifier") {
          const owner = object.object.name;
          const key = staticName(object.property, object.computed);
          if (owner === "module" && key === "exports") add(name, expr, entries);
          if (key === "prototype") add(`${owner}#${name}`, expr);
        }
        break;
      }
    }
  }
  // Bind local export aliases to the declaration in this exact snapshot, without
  // asking the live filesystem to resolve imports from a historical Git blob.
  for (const [item, local] of localExports) {
    item.context =
      imports.get(local) ??
      JSON.stringify(definitions.get(local)?.map((s) => [s.context, source.slice(s.start, s.end)]));
  }
  return (symbol) => {
    const name = canonicalSymbol(symbol);
    const local = definitions.get(name);
    const entry = entries.get(name);
    if (shadowed.has(name))
      return { status: "unverified", message: "an object spread may replace this export" };
    if (local) {
      if (!entry) return { status: "defined", spans: local };
      const exports = entry.map((s) => source.slice(s.start, s.end));
      return {
        status: "defined",
        spans: local.map((s) => ({ ...s, context: JSON.stringify([s.context, exports]) })),
      };
    }
    if (entry) return { status: "reexported", spans: entry };
    if (wildcard)
      return { status: "unverified", message: "unresolved wildcard or forwarded export" };
    if (imports.has(name)) return { status: "referenced_only" };
    if (!references) {
      const found = new Set<string>();
      traverse(ast, (node, parents) => {
        const parent = parents.at(-1)?.node;
        if (
          node.type === "Identifier" &&
          parent &&
          isReferenced(node, parent, parents.at(-2)?.node)
        )
          found.add(node.name);
      });
      references = found;
    }
    return { status: references.has(name) ? "referenced_only" : "missing" };
  };
}
