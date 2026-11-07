import test from 'node:test';
import assert from 'node:assert/strict';
import { rememberInput } from './document-memory.mjs';
test('linking memory sends editable document fields without display or persistence metadata', () => {
  const entry = { id:'Guide',recordId:'stable',title:'Guide',category:'rules',content:'Full agreed rules.',source:'fixture',tags:[],topics:[],revision:'r1',path:'.bone-project-wiki/knowledge/rules/Guide.md',schemaVersion:1,createdAt:'old',updatedAt:'new',section:'knowledge',htmlPreview:{ignored:true} };
  const result = rememberInput(entry,{summary:'Short agreed rules.',readWhen:'Before editing rules.',scopePaths:[],importance:'normal'});
  assert.equal(result.expectedRevision,'r1'); assert.equal(result.recordId,'stable'); assert.equal(result.content,'Full agreed rules.');
  assert.equal(result.status,'confirmed'); assert.equal(result.kind,'document');
  for (const field of ['path','schemaVersion','createdAt','updatedAt','section','htmlPreview','revision']) assert.equal(Object.hasOwn(result,field),false,field);
});
