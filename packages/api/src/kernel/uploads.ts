import { isRecursable } from "./guards.js";

/**
 * Builds the recursive upload processor for a resource. Uploads configured
 * fields (and relation fields) are written through the consumer's storage
 * port, converting uploaded files to their stored path; relation arrays are
 * walked recursively. Storage is generic infrastructure — the storage adapter
 * owns the actual bytes.
 */
export function createUploadProcessor(globalConfig: any) {
  const processUploads = async (data: any, localConfig: any): Promise<any> => {
    if (!data) return data;

    // 1. Handle Array (for Many relations)
    if (Array.isArray(data)) {
      return await Promise.all(data.map(item => processUploads(item, localConfig)));
    }

    // Only a container can carry upload fields and relations. A string, a
    // number or a boolean is returned unchanged instead of being spread into
    // an object.
    if (!isRecursable(data)) return data;

    const out = { ...data };

    // 2. Handle Local Uploads
    if (localConfig.uploads && globalConfig?.storage) {
      for (const fieldName in localConfig.uploads) {
        const val = out[fieldName];
        const uploadConfig = localConfig.uploads[fieldName];

        // Is it a single file?
        if (val && typeof val === "object" && (val instanceof Blob || val.constructor?.name === "File" || (val as any).name && (val as any).type)) {
          const path = await globalConfig.storage.upload(val, {
            folder: uploadConfig.folder,
            name: (val as any).name || `file_${Date.now()}`
          });
          out[fieldName] = path;
        }
        // Is it an array of files?
        else if (Array.isArray(val)) {
          const uploadedPaths = [];
          for (const item of val) {
            if (item && typeof item === "object" && (item instanceof Blob || item.constructor?.name === "File" || (item as any).name)) {
              const path = await globalConfig.storage.upload(item, {
                folder: uploadConfig.folder,
                name: (item as any).name || `file_${Date.now()}`
              });
              uploadedPaths.push(path);
            } else {
              uploadedPaths.push(item);
            }
          }
          out[fieldName] = uploadedPaths;
        }
      }
    }

    // 3. Recursive check for relations
    if (localConfig.relations) {
      const allRels = [
        ...(localConfig.relations.one ?? []),
        ...(localConfig.relations.many ?? []),
        ...(localConfig.relations.pivots ?? [])
      ];

      for (const rel of allRels) {
        // Ensure we only recurse if the property is actually a relation object/array,
        // and NOT just a simple string URL from an upload field.
        if (out[rel.name] !== undefined && isRecursable(out[rel.name])) {
          out[rel.name] = await processUploads(out[rel.name], rel);
        }
      }
    }

    return out;
  };

  return processUploads;
}
