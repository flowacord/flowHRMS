import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cloudinaryRefForRecord,
  cloudinaryRefInTenant,
  explainCloudinaryRefMismatch,
  parseOurCloudinaryUrl,
} from "@/lib/cloudinary/ref";
import { mediaPathOk } from "@/lib/media/bucket";

/**
 * Stored Cloudinary links are untrusted input: they come back from the phone
 * or browser. Only a file on OUR account, inside the company's own folder,
 * may be stored or signed (lib/cloudinary/ref.ts).
 */
const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const CLOUD = "flowhrms-test-cloud";

const url = (path: string, cloud = CLOUD) => `https://res.cloudinary.com/${cloud}/${path}`;

let previous: string | undefined;
beforeAll(() => {
  previous = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = CLOUD;
});
afterAll(() => {
  if (previous === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
  else process.env.CLOUDINARY_CLOUD_NAME = previous;
});

describe("parseOurCloudinaryUrl", () => {
  it("takes apart an authenticated image link, version and signature included", () => {
    const ref = parseOurCloudinaryUrl(
      url(`image/authenticated/s--abc123--/v1729000000/flowhrms/${TENANT}/task-proofs/t1/photo.jpg`),
    );
    expect(ref).toEqual({
      resourceType: "image",
      deliveryType: "authenticated",
      publicId: `flowhrms/${TENANT}/task-proofs/t1/photo`,
      format: "jpg",
    });
  });

  it("keeps a raw file's extension in its public id", () => {
    const ref = parseOurCloudinaryUrl(
      url(`raw/upload/v1/flowhrms/${TENANT}/vault-documents/m1/offer.pdf`),
    );
    expect(ref).toMatchObject({ resourceType: "raw", publicId: `flowhrms/${TENANT}/vault-documents/m1/offer.pdf`, format: "" });
  });

  it("refuses other hosts, other accounts, plain http and lookalikes", () => {
    const path = `image/upload/v1/flowhrms/${TENANT}/profiles/p.jpg`;
    expect(parseOurCloudinaryUrl(url(path, "someone-else"))).toBeNull();
    expect(parseOurCloudinaryUrl(`http://res.cloudinary.com/${CLOUD}/${path}`)).toBeNull();
    expect(parseOurCloudinaryUrl(`https://evil.example/${CLOUD}/${path}?cloudinary.com`)).toBeNull();
    expect(parseOurCloudinaryUrl(`https://res.cloudinary.com.evil.example/${CLOUD}/${path}`)).toBeNull();
    expect(parseOurCloudinaryUrl("not a url")).toBeNull();
  });

  it("refuses files outside our flowhrms folder, and path tricks", () => {
    expect(parseOurCloudinaryUrl(url("image/upload/v1/other/thing.jpg"))).toBeNull();
    expect(parseOurCloudinaryUrl(url(`image/fetch/flowhrms/${TENANT}/x.jpg`))).toBeNull();
    // An encoded slash smuggling "..": refused outright.
    expect(
      parseOurCloudinaryUrl(url(`image/upload/v1/flowhrms/${TENANT}%2F..%2F${OTHER}/x.jpg`)),
    ).toBeNull();
    // A literal "/../" is resolved by the URL itself: the link really points
    // into the other company's folder, so it belongs to them, not to us.
    const dotted = url(`image/upload/v1/flowhrms/${TENANT}/../${OTHER}/x.jpg`);
    expect(cloudinaryRefInTenant(dotted, TENANT)).toBe(false);
  });

  it("knows nothing when no cloud is configured", () => {
    const saved = process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_CLOUD_NAME;
    try {
      expect(parseOurCloudinaryUrl(url(`image/upload/v1/flowhrms/${TENANT}/profiles/p.jpg`))).toBeNull();
    } finally {
      process.env.CLOUDINARY_CLOUD_NAME = saved;
    }
  });
});

describe("cloudinaryRefInTenant", () => {
  const proof = url(`image/authenticated/v1/flowhrms/${TENANT}/task-proofs/t1/photo.jpg`);

  it("accepts a file in the company's own folder", () => {
    expect(cloudinaryRefInTenant(proof, TENANT)).toBe(true);
    expect(cloudinaryRefInTenant(proof, TENANT, "task-proofs")).toBe(true);
  });

  it("refuses another company's file, and the wrong category", () => {
    expect(cloudinaryRefInTenant(proof, OTHER)).toBe(false);
    expect(cloudinaryRefInTenant(proof, TENANT, "vault-documents")).toBe(false);
  });
});

describe("cloudinaryRefForRecord", () => {
  const TASK = "55555555-5555-4555-8555-555555555555";
  const OTHER_TASK = "66666666-6666-4666-8666-666666666666";

  it("accepts a new upload filed under this task in this company", () => {
    const link = url(`image/authenticated/v1/flowhrms/${TENANT}/task-proofs/${TASK}/p.jpg`);
    expect(cloudinaryRefForRecord(link, TENANT, "task-proofs", TASK)).toBe(true);
  });

  it("accepts an older phone upload filed under this task (no company in the path)", () => {
    const link = url(`image/upload/v1/flowhrms/task-proofs/${TASK}/p.jpg`);
    expect(cloudinaryRefForRecord(link, TENANT, "task-proofs", TASK)).toBe(true);
  });

  it("refuses another task's file, another company's, and a file with no owner", () => {
    expect(
      cloudinaryRefForRecord(url(`image/upload/v1/flowhrms/task-proofs/${OTHER_TASK}/p.jpg`), TENANT, "task-proofs", TASK),
    ).toBe(false);
    expect(
      cloudinaryRefForRecord(url(`image/upload/v1/flowhrms/${OTHER}/task-proofs/${TASK}/p.jpg`), TENANT, "task-proofs", TASK),
    ).toBe(false);
    expect(
      cloudinaryRefForRecord(url("raw/upload/v1/flowhrms/vault-documents/offer.pdf"), TENANT, "vault-documents", TASK),
    ).toBe(false);
    expect(cloudinaryRefForRecord(url(`image/upload/v1/flowhrms/task-proofs/${TASK}/p.jpg`), TENANT, "task-proofs", "")).toBe(false);
  });
});

describe("mediaPathOk with links", () => {
  it("accepts our own company's Cloudinary file", () => {
    expect(mediaPathOk(url(`image/authenticated/v1/flowhrms/${TENANT}/profiles/m1/p.jpg`), TENANT, "photos")).toBe(true);
  });

  it("refuses any link merely mentioning cloudinary.com, or another company's", () => {
    expect(mediaPathOk(`https://evil.example/p.jpg?cloudinary.com`, TENANT, "photos")).toBe(false);
    expect(mediaPathOk(`https://evil.example/${TENANT}/p.jpg`, TENANT, "photos")).toBe(false);
    expect(mediaPathOk(url(`image/upload/v1/flowhrms/${OTHER}/profiles/p.jpg`), TENANT, "photos")).toBe(false);
  });
});

describe("explainCloudinaryRefMismatch (for the upload log)", () => {
  const TASK = "33333333-3333-4333-8333-333333333333";

  it("says ok for a link that would be accepted", () => {
    expect(
      explainCloudinaryRefMismatch(url(`image/authenticated/v1/flowhrms/${TENANT}/task-proofs/${TASK}/p.jpg`), TENANT, "task-proofs", TASK),
    ).toBe("ok");
  });

  it("names what is wrong, without echoing the whole link", () => {
    expect(explainCloudinaryRefMismatch("", TENANT, "task-proofs", TASK)).toBe("no link");
    expect(explainCloudinaryRefMismatch("not a url", TENANT, "task-proofs", TASK)).toBe("not a link");
    expect(explainCloudinaryRefMismatch("https://evil.example/p.jpg", TENANT, "task-proofs", TASK)).toBe(
      "not Cloudinary (host evil.example)",
    );
    expect(explainCloudinaryRefMismatch(url("image/upload/v1/flowhrms/x/p.jpg", "other-cloud"), TENANT, "task-proofs", TASK)).toMatch(
      /not a file on our Cloudinary account/,
    );
    expect(
      explainCloudinaryRefMismatch(url(`image/authenticated/v1/flowhrms/${OTHER}/task-proofs/${TASK}/p.jpg`), TENANT, "task-proofs", TASK),
    ).toBe(`filed under flowhrms/${OTHER}/task-proofs/${TASK}/, expected flowhrms/${TENANT}/task-proofs/${TASK}/`);
  });
});
