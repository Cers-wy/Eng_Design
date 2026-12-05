const jsonToken = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}\[\],:]/g;

export function formatJson(source) {
  const input = source.replace(/^\uFEFF/, '');
  if (!input.trim()) throw new Error('请先输入 JSON');
  try {
    JSON.parse(input);
  } catch {
    throw new Error('JSON 格式不正确，请检查引号、逗号和括号');
  }

  // Keep the original token spelling, key order and numeric precision.
  const tokens = input.match(jsonToken);

  let depth = 0;
  const line = () => '\n' + '  '.repeat(depth);
  const pieces = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    const previous = tokens[index - 1];
    if (token === '{' || token === '[') {
      pieces.push(token);
      depth++;
      if (tokens[index + 1] !== (token === '{' ? '}' : ']')) pieces.push(line());
    } else if (token === '}' || token === ']') {
      depth--;
      if (previous !== (token === '}' ? '{' : '[')) pieces.push(line());
      pieces.push(token);
    } else if (token === ',') {
      pieces.push(token, line());
    } else {
      pieces.push(token === ':' ? ': ' : token);
    }
  }
  return pieces.join('');
}
