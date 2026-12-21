import { parse, type ParserPlugin } from "@babel/parser";
import { getBindingIdentifiers, type Node, traverse, isReferenced } from "@babel/types";
import type { LookupSymbol, SymbolSpan } from "./code-symbols.js";

function staticName(node: Node, computed = false): string | undefined {
  if (node.type === "StringLiteral") return node.value;
  if (!computed && node.type === "Identifier") return node.name;
  return undefined;
}

function span(node: Node): SymbolSpan {
  const body =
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
  const callable = body?.type === "ArrowFunctionExpression" || body?.type === "FunctionExpression";
  const bodyStart = callable ? body.body.start : body?.start;
  return {
    start: node.start!,
    end: node.end!,
    line: node.loc!.start.line,
    ...(bodyStart != null && { bodyStart }),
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
  const imports = new Set<string>();
  let references: Set<string> | undefined;
  let wildcard = false;
  function add(name: string | undefined, node: Node, table = definitions) {
    if (!name) return;
    const all = table.get(name) ?? [];
    all.push(span(node));
    table.set(name, all);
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
      if (value.properties.some((p) => p.type === "SpreadElement")) wildcard = true;
    } else if (value.type === "FunctionExpression" || value.type === "ClassExpression") {
      add(value.id?.name, value);
      if (value.type === "ClassExpression") members(value.id?.name, value.body.body);
    } else if (isRequire(value)) wildcard = true;
  }
  for (const statement of ast.program.body) {
    if (statement.type === "ImportDeclaration") {
      for (const spec of statement.specifiers) imports.add(spec.local.name);
      continue;
    }
    if (statement.type === "TSExportAssignment") exportedValue(statement.expression);
    if (statement.type === "ExportDefaultDeclaration") exportedValue(statement.declaration);
    if (statement.type === "ExportAllDeclaration") {
      wildcard = true;
      continue;
    }
    if (statement.type === "ExportNamedDeclaration") {
      for (const spec of statement.specifiers) add(staticName(spec.exported), statement, entries);
    }
    const node =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;
    if (!node) continue;
    switch (node.type) {
      case "FunctionDeclaration":
      case "TSDeclareFunction":
        add(node.id?.name, node);
        break;
      case "TSModuleDeclaration":
        add(staticName(node.id), node);
        break;
      case "TSEnumDeclaration":
        add(node.id.name, node);
        for (const member of node.members) {
          const key = staticName(member.id);
          if (key) add(`${node.id.name}#${key}`, member);
        }
        break;
      case "ClassDeclaration":
        add(node.id?.name, node);
        members(node.id?.name, node.body.body);
        break;
      case "TSInterfaceDeclaration":
        add(node.id.name, node);
        members(node.id.name, node.body.body);
        break;
      case "TSTypeAliasDeclaration":
        add(node.id.name, node);
        if (node.typeAnnotation.type === "TSTypeLiteral")
          members(node.id.name, node.typeAnnotation.members);
        break;
      case "VariableDeclaration":
        for (const decl of node.declarations) {
          for (const name of Object.keys(getBindingIdentifiers(decl.id))) {
            if (isRequire(decl.init)) imports.add(name);
            else add(name, decl);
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
  return (symbol) => {
    const name = symbol.trim().replace(".prototype.", "#").replace(".", "#");
    const local = definitions.get(name);
    if (local) return { status: "defined", spans: local };
    const entry = entries.get(name);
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
