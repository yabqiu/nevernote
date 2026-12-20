export function isTerraform(sample) {
  return /^\s*(?:(?:terraform|locals|required_providers|lifecycle)\s*|(?:resource|data|ephemeral)\s+"[^"\n]+"\s+"[^"\n]+"\s*|(?:provider|module|variable|output|backend|dynamic|provisioner|check)\s+"[^"\n]+"\s*)\{/m.test(
    sample,
  );
}

export function terraform(hl) {
  const keywords = {
    keyword:
      'terraform resource data provider module variable output locals backend required_providers required_version dynamic lifecycle provisioner connection validation precondition postcondition check moved import removed ephemeral for in if for_each count depends_on',
    type: 'string number bool list set map object tuple optional any',
    built_in: 'true false null var local each self path',
  };
  const expression = {
    begin: /[$%]\{/,
    end: /\}/,
    scope: 'keyword',
    keywords,
    contains: [hl.QUOTE_STRING_MODE, hl.NUMBER_MODE],
  };
  const contents = [hl.BACKSLASH_ESCAPE, { match: /\$\$\{|%%\{/ }, expression];
  return {
    name: 'Terraform',
    aliases: ['hcl', 'tf', 'tfvars'],
    disableAutodetect: true,
    keywords,
    contains: [
      hl.HASH_COMMENT_MODE,
      hl.C_LINE_COMMENT_MODE,
      hl.C_BLOCK_COMMENT_MODE,
      hl.END_SAME_AS_BEGIN({
        scope: 'string',
        begin: /<<-?([\w-]+)\s*$/,
        end: /^[ \t]*([\w-]+)[ \t]*$/,
        contains: contents,
      }),
      { scope: 'string', begin: /"/, end: /"/, contains: contents },
      { scope: 'title', match: /[a-zA-Z_][\w-]*(?=\s*=(?!=|>))/ },
      { scope: 'built_in', match: /[a-zA-Z_][\w-]*(?=\s*\()/ },
      hl.NUMBER_MODE,
    ],
  };
}
