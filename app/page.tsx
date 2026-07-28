"use client";

import {
  type ChangeEvent,
  type CSSProperties,
  useEffect,
  useMemo,
  useState,
} from "react";

type Step = "request" | "products" | "source" | "quote";
type EvidenceSource = "description" | "image" | "both" | "manual";

type Product = {
  id: string;
  name: string;
  brand: string;
  model: string;
  quantity: string;
  specs: string;
  category: string;
  confidence: number;
  evidence: EvidenceSource;
  suggestedModels: string[];
  blockers: string[];
  confirmed: boolean;
};

type Candidate = {
  id: string;
  productId: string;
  title: string;
  shop: string;
  model: string;
  specs: string;
  price: string;
  url: string;
  stock: string;
  invoice: string;
  shipping: string;
  remark: string;
  createdAt: string;
};

type UploadItem = {
  id: string;
  file: File;
  preview: string;
};

type ReplySummary = {
  stock: string;
  invoice: string;
  shipping: string;
  price: string;
  missing: string[];
};

type SavedTask = {
  id: string;
  title: string;
  description: string;
  destination: string;
  savedAt: string;
  products: Product[];
  candidates: Candidate[];
  rawOcr: string;
  analysisNotes: string[];
};

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
const STORAGE_KEY = "part-finder-complete-v2";
const HISTORY_KEY = "part-finder-history-v2";

const STEPS: Array<{ id: Step; label: string; hint: string }> = [
  { id: "request", label: "录入需求", hint: "图片和描述" },
  { id: "products", label: "核对产品", hint: "型号和规格" },
  { id: "source", label: "寻找商品", hint: "搜索和比较" },
  { id: "quote", label: "询价记录", hint: "客服和报价" },
];

const emptyCandidate = {
  title: "",
  shop: "",
  model: "",
  specs: "",
  price: "",
  url: "",
};

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

const normalizeModel = (value: string) =>
  value.toUpperCase().replace(/[^A-Z0-9]/g, "");

const getSpecTokens = (value: string) =>
  value
    .toUpperCase()
    .split(/[；;，,\s/、]+/)
    .map((token) => token.replace(/[^A-Z0-9一-龥.*×-]/g, ""))
    .filter((token) => token.length >= 2);

function extractModels(text: string) {
  const normalized = text.toUpperCase().replace(/[‐–—]/g, "-");
  const matches =
    normalized.match(
      /\b(?:[A-Z]{1,8}[A-Z0-9]*\d[A-Z0-9]*(?:[-/.][A-Z0-9*]+){1,5}|\d{2,}[A-Z]{1,5}\d+[A-Z0-9]*)\b/g,
    ) ?? [];
  return [...new Set(matches.map((item) => item.replace(/[.,;，；。]+$/g, "")))];
}

function sourceFor(model: string, description: string, imageText: string): EvidenceSource {
  if (!model) return description.trim() && imageText.trim() ? "both" : description.trim() ? "description" : "image";
  const normalized = normalizeModel(model);
  const inDescription = normalizeModel(description).includes(normalized);
  const inImage = normalizeModel(imageText).includes(normalized);
  if (inDescription && inImage) return "both";
  if (inDescription) return "description";
  if (inImage) return "image";
  return "manual";
}

function confidenceFor(source: EvidenceSource, adjustment = 0) {
  const base = source === "both" ? 94 : source === "description" ? 88 : source === "image" ? 76 : 55;
  return Math.max(20, Math.min(98, base + adjustment));
}

function findPreferredMatch(
  description: string,
  imageText: string,
  expression: RegExp,
) {
  return description.match(expression)?.[0] ?? imageText.match(expression)?.[0] ?? "";
}

function inferLineDetails(model: string, text: string) {
  const line =
    text
      .split(/\n+/)
      .find((item) => normalizeModel(item).includes(normalizeModel(model))) ?? text.slice(0, 220);
  const brand =
    line.match(
      /(?:品牌|牌子)[:：]?\s*([A-Za-z][A-Za-z0-9 ._-]{1,24}|[\u4e00-\u9fff]{2,10})/i,
    )?.[1]?.trim() ?? "待确认";
  const quantity =
    line.match(/(?:数量|需求)[:：]?\s*(\d+(?:\.\d+)?\s*(?:个|件|台|套|米|条|只|根)?)/)?.[1] ??
    line.match(/(\d+(?:\.\d+)?\s*(?:个|件|台|套|米|条|只|根))/)?.[1] ??
    "待确认";
  const explicitName = line.match(
    /(?:货品名|品名|产品名称|名称)[:：]?\s*([^，,；;\n]{2,28})/,
  )?.[1];
  const chineseSegments = line
    .replace(model, " ")
    .replace(/(?:品牌|牌子|规格型号|型号|数量)[:：]?/g, " ")
    .match(/[\u4e00-\u9fff]{2,18}/g);
  const name =
    explicitName?.trim() ??
    chineseSegments?.find(
      (item) => !/品牌|规格|型号|数量|客户|需要|采购|报价/.test(item),
    ) ??
    "待确认产品";

  return {
    line: line.trim(),
    brand,
    quantity,
    name,
  };
}

function inferProducts(description: string, imageText: string) {
  const preferredText = `${description}\n${imageText}`;
  const products: Product[] = [];

  const add = (
    product: Omit<Product, "id" | "evidence" | "confidence" | "confirmed"> & {
      confidenceAdjustment?: number;
    },
  ) => {
    const evidence = sourceFor(product.model, description, imageText);
    const duplicate = product.model
      ? products.some(
          (item) => normalizeModel(item.model) === normalizeModel(product.model),
        )
      : products.some((item) => item.name === product.name);
    if (duplicate) return;
    const { confidenceAdjustment = 0, ...rest } = product;
    products.push({
      ...rest,
      id: newId(),
      evidence,
      confidence: confidenceFor(evidence, confidenceAdjustment),
      confirmed: false,
    });
  };

  const flk = findPreferredMatch(
    description,
    imageText,
    /FLK[-‐–—]?08LF03[-‐–—]?00/i,
  );
  if (flk) {
    add({
      name: "组装机传感器连接器",
      brand: /飞克[勒勤]/.test(preferredText)
        ? preferredText.match(/飞克[勒勤]/)?.[0] ?? "待确认"
        : "待确认",
      model: "FLK-08LF03-00",
      quantity:
        preferredText.match(/数量[:：]?\s*(\d+\s*(?:个|件)?)/)?.[1] ?? "1",
      specs: "直公头；3针；M8",
      category: "传感器连接器",
      suggestedModels: [],
      blockers: [],
      confidenceAdjustment: 2,
    });
  }

  const belt = findPreferredMatch(description, imageText, /\b50AT10\b/i);
  if (belt) {
    add({
      name: "静电喷涂机轨道皮带",
      brand:
        preferredText.match(/品牌[:：]?\s*([\u4e00-\u9fffA-Za-z]{2,10})/)?.[1] ??
        "待确认",
      model: "50AT10",
      quantity:
        preferredText.match(/(?:数量[:：]?\s*)?(16\s*米)/)?.[1] ?? "待确认",
      specs: "同步带/轨道皮带；请核对宽度、齿距和总长度",
      category: "工业皮带",
      suggestedModels: [],
      blockers: ["请确认50AT10是皮带规格，并补充宽度和总长度"],
    });
  }

  const ina = findPreferredMatch(
    description,
    imageText,
    /\bKWS[A-Z]25[-‐–—]?V1[-‐–—]?G3\b/i,
  );
  if (ina) {
    const model = ina.toUpperCase().replace(/[‐–—]/g, "-");
    const isKnownShape = model.includes("KWSE");
    add({
      name: "静电喷涂轨道滑块",
      brand: "INA",
      model,
      quantity:
        preferredText.match(/(?:数量[:：]?\s*)?(\d+\s*个)/)?.[1] ?? "待确认",
      specs: "25规格；V1预载；G3精度",
      category: "直线导轨滑块",
      suggestedModels: isKnownShape ? [] : ["KWSE25-V1-G3"],
      blockers: isKnownShape ? [] : ["型号中的 E/Z 可能识别错误，请查看原图或铭牌"],
      confidenceAdjustment: isKnownShape ? 1 : -8,
    });
  }

  const vpl = findPreferredMatch(
    description,
    imageText,
    /\bVPL[-‐–—]?[AB]?0752E[-‐–—]?PK12AA\b/i,
  );
  if (vpl) {
    const model = vpl.toUpperCase().replace(/[‐–—]/g, "-").replace(/^VPL(?=[AB0])/, "VPL-");
    const hasVoltageClass = /^VPL-[AB]/.test(model);
    add({
      name: "静电喷涂伺服电机",
      brand: "Allen-Bradley / AB",
      model,
      quantity:
        preferredText.match(/(?:数量[:：]?\s*)?(\d+\s*台)/)?.[1] ?? "待确认",
      specs: "Kinetix VPL低惯量伺服电机",
      category: "伺服电机",
      suggestedModels: hasVoltageClass
        ? []
        : ["VPL-A0752E-PK12AA", "VPL-B0752E-PK12AA"],
      blockers: hasVoltageClass
        ? []
        : ["型号缺少A/B电压类别，240V与480V不能互换"],
      confidenceAdjustment: hasVoltageClass ? 1 : -12,
    });
  }

  if (
    /欧式\s*35\s*[-–—]\s*50/i.test(preferredText) ||
    (/M16\s*[*×X]\s*1[.]?5/i.test(preferredText) &&
      /6\s*MM/i.test(preferredText))
  ) {
    add({
      name: "欧式35–50转换接头",
      brand: "待确认",
      model: "",
      quantity: "1",
      specs: "M16×1.5螺纹；6mm进水接头；插头约12.8mm；总长约70mm",
      category: "焊机水冷转换接头",
      suggestedModels: [],
      blockers: ["没有明确型号，必须逐项核对接口、螺纹和尺寸"],
      confidenceAdjustment: -5,
    });
  }

  const knownModels = new Set(products.map((item) => normalizeModel(item.model)));
  const descriptionModels = extractModels(description);
  const imageModels = extractModels(imageText);
  const allModels = [...descriptionModels, ...imageModels];

  for (const detectedModel of allModels) {
    const normalized = normalizeModel(detectedModel);
    if (!normalized || knownModels.has(normalized) || normalized.length < 5) continue;
    const details = inferLineDetails(detectedModel, preferredText);
    add({
      name: details.name,
      brand: details.brand,
      model: detectedModel,
      quantity: details.quantity,
      specs: details.line.slice(0, 180),
      category: "待分类",
      suggestedModels: [],
      blockers: details.brand === "待确认" ? ["品牌尚未确认"] : [],
      confidenceAdjustment: 0,
    });
    knownModels.add(normalized);
  }

  if (products.length === 0 && preferredText.trim()) {
    const firstLine =
      preferredText
        .split(/\n+/)
        .map((line) => line.trim())
        .find((line) => line.length >= 2) ?? "";
    add({
      name: firstLine.slice(0, 32) || "待确认产品",
      brand: "待确认",
      model: "",
      quantity: "待确认",
      specs: preferredText.trim().slice(0, 200),
      category: "待分类",
      suggestedModels: [],
      blockers: ["没有识别到明确型号，请人工补充品名、型号或关键尺寸"],
      confidenceAdjustment: -18,
    });
  }

  const descriptionSet = new Set(descriptionModels.map(normalizeModel));
  const imageSet = new Set(imageModels.map(normalizeModel));
  const shared = [...descriptionSet].filter((item) => imageSet.has(item));
  const notes: string[] = [];
  if (description.trim() && imageText.trim()) {
    if (descriptionSet.size && imageSet.size && shared.length === 0) {
      notes.push("客户描述与图片OCR没有识别到相同型号，请逐项核对后再搜索");
    } else {
      notes.push("已综合客户描述和图片文字；相同信息已合并");
    }
  } else if (description.trim()) {
    notes.push("本次结果来自客户文字描述");
  } else if (imageText.trim()) {
    notes.push("本次结果来自图片OCR，请重点核对型号字符");
  }

  return { products, notes };
}

function buildQueries(product: Product) {
  const values = [
    product.model,
    product.model && product.brand !== "待确认"
      ? `${product.brand} ${product.model}`
      : "",
    product.model ? `${product.name} ${product.model}` : `${product.name} ${product.specs}`,
    product.model ? product.model.replace(/[-\s]/g, "") : "",
    ...product.suggestedModels,
    `${product.category} ${product.specs}`,
  ];
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].slice(0, 7);
}

function scoreCandidate(product: Product, candidate: Candidate) {
  const reasons: string[] = [];
  let score = 0;
  let hardMismatch = false;
  const productModel = normalizeModel(product.model);
  const candidateText = `${candidate.title} ${candidate.model} ${candidate.specs}`.toUpperCase();
  const candidateModel = normalizeModel(candidate.model);

  if (productModel && candidateModel) {
    if (productModel === candidateModel) {
      score += 60;
      reasons.push("完整型号一致");
    } else if (
      product.suggestedModels.some(
        (suggested) => normalizeModel(suggested) === candidateModel,
      )
    ) {
      score += 38;
      reasons.push("命中疑似修正型号");
    } else {
      hardMismatch = true;
      reasons.push("型号不一致");
    }
  } else if (productModel && normalizeModel(candidateText).includes(productModel)) {
    score += 48;
    reasons.push("标题包含完整型号");
  } else {
    reasons.push("缺少完整型号");
  }

  const brandTokens = product.brand
    .toUpperCase()
    .split(/[\s/]+/)
    .filter((token) => token.length >= 2 && token !== "待确认");
  if (brandTokens.some((token) => candidateText.includes(token))) {
    score += 15;
    reasons.push("品牌一致");
  }

  const specTokens = getSpecTokens(product.specs);
  const matchedSpecs = specTokens.filter((token) => candidateText.includes(token));
  if (matchedSpecs.length) {
    score += Math.min(25, matchedSpecs.length * 7);
    reasons.push(`命中${matchedSpecs.length}项规格`);
  } else if (specTokens.length) {
    reasons.push("规格待核实");
  }

  if (!product.confirmed || product.blockers.length) {
    score = Math.min(score, 79);
    reasons.push("需求尚未确认");
  }

  const status = hardMismatch
    ? "reject"
    : score >= 80
      ? "strong"
      : score >= 45
        ? "review"
        : "weak";

  return { score: Math.max(0, Math.min(score, 100)), status, reasons };
}

function parseReply(text: string): ReplySummary {
  const compact = text.replace(/\s+/g, "");
  const noStock = /无现货|没有现货|没现货|缺货|需要订货|预定/.test(compact);
  const hasStock = /有现货|现货|库存充足|可以发/.test(compact) && !noStock;
  const invoice = /专票/.test(compact)
    ? "可开专票"
    : /普票/.test(compact)
      ? "可开普票"
      : /不开票|不能开票|不开发票/.test(compact)
        ? "不可开票"
        : /开票|发票/.test(compact)
          ? "可开票，类型待确认"
          : "未提及";
  const shipping = /不包邮|运费另计|到付/.test(compact)
    ? "不包邮/运费另计"
    : /包邮/.test(compact)
      ? "包邮"
      : "未提及";
  const priceMatch = text.match(/(?:¥|￥)?\s*(\d+(?:\.\d{1,2})?)\s*(?:元|块)/);
  const missing: string[] = [];
  if (!hasStock && !noStock) missing.push("库存");
  if (invoice === "未提及") missing.push("发票");
  if (shipping === "未提及") missing.push("运费");
  if (!priceMatch) missing.push("价格");

  return {
    stock: noStock ? "无现货/需订货" : hasStock ? "有现货" : "未提及",
    invoice,
    shipping,
    price: priceMatch ? `¥${priceMatch[1]}` : "未提及",
    missing,
  };
}

function csvCell(value: string | number) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

export default function Home() {
  const [step, setStep] = useState<Step>("request");
  const [taskTitle, setTaskTitle] = useState("");
  const [description, setDescription] = useState("");
  const [destination, setDestination] = useState("");
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [rawOcr, setRawOcr] = useState("");
  const [analysisNotes, setAnalysisNotes] = useState<string[]>([]);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(0);
  const [ocrStatus, setOcrStatus] = useState("");
  const [toast, setToast] = useState("");
  const [history, setHistory] = useState<SavedTask[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [replySummary, setReplySummary] = useState<ReplySummary | null>(null);
  const [activeCandidateId, setActiveCandidateId] = useState("");
  const [candidateDraft, setCandidateDraft] = useState(emptyCandidate);
  const [hydrated, setHydrated] = useState(false);

  const selectedProduct = useMemo(
    () => products.find((product) => product.id === selectedProductId) ?? products[0],
    [products, selectedProductId],
  );

  const selectedCandidates = useMemo(
    () =>
      selectedProduct
        ? candidates
            .filter((candidate) => candidate.productId === selectedProduct.id)
            .map((candidate) => ({
              candidate,
              evaluation: scoreCandidate(selectedProduct, candidate),
            }))
            .sort((a, b) => b.evaluation.score - a.evaluation.score)
        : [],
    [candidates, selectedProduct],
  );

  const activeCandidate =
    candidates.find((candidate) => candidate.id === activeCandidateId) ??
    selectedCandidates[0]?.candidate;

  const unresolvedCount = products.filter(
    (product) => !product.confirmed || product.blockers.length > 0,
  ).length;

  useEffect(() => {
    const restoreTimer = window.setTimeout(() => {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      const savedHistory = window.localStorage.getItem(HISTORY_KEY);
      try {
        if (saved) {
          const parsed = JSON.parse(saved);
          setTaskTitle(parsed.taskTitle ?? "");
          setDescription(parsed.description ?? "");
          setDestination(parsed.destination ?? "");
          setProducts(parsed.products ?? []);
          setCandidates(parsed.candidates ?? []);
          setRawOcr(parsed.rawOcr ?? "");
          setAnalysisNotes(parsed.analysisNotes ?? []);
          setSelectedProductId(
            parsed.selectedProductId ?? parsed.products?.[0]?.id ?? "",
          );
        }
        if (savedHistory) setHistory(JSON.parse(savedHistory));
      } catch {
        window.localStorage.removeItem(STORAGE_KEY);
        window.localStorage.removeItem(HISTORY_KEY);
      }
      setHydrated(true);
    }, 0);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register(`${BASE_PATH}/sw.js`)
        .catch(() => undefined);
    }

    return () => window.clearTimeout(restoreTimer);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        taskTitle,
        description,
        destination,
        products,
        candidates,
        rawOcr,
        analysisNotes,
        selectedProductId,
      }),
    );
  }, [
    taskTitle,
    description,
    destination,
    products,
    candidates,
    rawOcr,
    analysisNotes,
    selectedProductId,
    hydrated,
  ]);

  useEffect(
    () => () => {
      uploads.forEach((upload) => URL.revokeObjectURL(upload.preview));
    },
    [uploads],
  );

  const showToast = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 1900);
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast("已复制");
    } catch {
      showToast("请长按文字复制");
    }
  };

  const onFilesSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    const next = files.map((file) => ({
      id: newId(),
      file,
      preview: URL.createObjectURL(file),
    }));
    setUploads((current) => [...current, ...next].slice(0, 8));
    event.target.value = "";
  };

  const removeUpload = (id: string) => {
    setUploads((current) => {
      const target = current.find((item) => item.id === id);
      if (target) URL.revokeObjectURL(target.preview);
      return current.filter((item) => item.id !== id);
    });
  };

  const finishAnalysis = (imageText: string) => {
    const result = inferProducts(description, imageText);
    if (!result.products.length) {
      showToast("没有提取到产品信息，请补充描述");
      return;
    }
    setRawOcr(imageText);
    setProducts(result.products);
    setCandidates([]);
    setAnalysisNotes(result.notes);
    setSelectedProductId(result.products[0].id);
    setReplyText("");
    setReplySummary(null);
    setStep("products");
  };

  const analyzeRequest = async () => {
    if (!description.trim() && !uploads.length) {
      showToast("请上传图片或填写客户描述");
      return;
    }
    if (!uploads.length) {
      finishAnalysis("");
      return;
    }

    setOcrBusy(true);
    setOcrProgress(1);
    setOcrStatus("正在准备图片识别，首次使用可能需要几十秒");
    let worker: Awaited<
      ReturnType<(typeof import("tesseract.js"))["createWorker"]>
    > | null = null;

    try {
      const { createWorker } = await import("tesseract.js");
      let currentIndex = 0;
      worker = await createWorker(["chi_sim", "eng"], undefined, {
        langPath: `${BASE_PATH}/tessdata`,
        logger: (message) => {
          const percent = Math.round(
            ((currentIndex + (message.progress || 0)) / uploads.length) * 100,
          );
          setOcrProgress(Math.max(1, Math.min(percent, 99)));
          setOcrStatus(
            message.status === "recognizing text"
              ? `正在读取第 ${currentIndex + 1}/${uploads.length} 张图片`
              : "正在加载识别组件",
          );
        },
      });

      const texts: string[] = [];
      for (let index = 0; index < uploads.length; index += 1) {
        currentIndex = index;
        const result = await worker.recognize(uploads[index].file, {
          rotateAuto: true,
        });
        texts.push(result.data.text);
      }
      setOcrProgress(100);
      setOcrStatus("分析完成");
      finishAnalysis(texts.join("\n\n"));
    } catch (error) {
      console.error(error);
      if (description.trim()) {
        finishAnalysis("");
        showToast("图片读取失败，已先分析文字描述");
      } else {
        showToast("图片读取失败，请重试或填写描述");
      }
    } finally {
      if (worker) await worker.terminate().catch(() => undefined);
      setOcrBusy(false);
    }
  };

  const updateProduct = (
    id: string,
    field: keyof Product,
    value: string | boolean,
  ) => {
    setProducts((current) =>
      current.map((product) =>
        product.id === id
          ? {
              ...product,
              [field]:
                field === "suggestedModels" && typeof value === "string"
                  ? value
                      .split(/[,，\n]/)
                      .map((item) => item.trim())
                      .filter(Boolean)
                  : value,
            }
          : product,
      ),
    );
  };

  const resolveBlocker = (id: string, blocker: string) => {
    setProducts((current) =>
      current.map((product) =>
        product.id === id
          ? {
              ...product,
              blockers: product.blockers.filter((item) => item !== blocker),
            }
          : product,
      ),
    );
  };

  const addBlankProduct = () => {
    const product: Product = {
      id: newId(),
      name: "待确认产品",
      brand: "待确认",
      model: "",
      quantity: "1",
      specs: "",
      category: "待分类",
      confidence: 50,
      evidence: "manual",
      suggestedModels: [],
      blockers: [],
      confirmed: false,
    };
    setProducts((current) => [...current, product]);
    setSelectedProductId(product.id);
  };

  const deleteProduct = (id: string) => {
    const next = products.filter((product) => product.id !== id);
    setProducts(next);
    setCandidates((current) =>
      current.filter((candidate) => candidate.productId !== id),
    );
    setSelectedProductId(next[0]?.id ?? "");
  };

  const addCandidate = () => {
    if (!selectedProduct) return;
    if (!candidateDraft.title.trim() && !candidateDraft.model.trim()) {
      showToast("至少填写商品标题或型号");
      return;
    }
    const candidate: Candidate = {
      id: newId(),
      productId: selectedProduct.id,
      ...candidateDraft,
      stock: "待询问",
      invoice: "待询问",
      shipping: "待询问",
      remark: "",
      createdAt: new Date().toISOString(),
    };
    setCandidates((current) => [...current, candidate]);
    setActiveCandidateId(candidate.id);
    setCandidateDraft(emptyCandidate);
    showToast("候选商品已加入");
  };

  const deleteCandidate = (id: string) => {
    setCandidates((current) => current.filter((candidate) => candidate.id !== id));
    if (activeCandidateId === id) setActiveCandidateId("");
  };

  const inquiryText = selectedProduct
    ? `您好，想确认以下产品：

品名：${selectedProduct.name}
品牌：${selectedProduct.brand}
型号：${selectedProduct.model || "暂无明确型号"}
数量：${selectedProduct.quantity}
关键规格：${selectedProduct.specs}
${activeCandidate ? `贵店商品：${activeCandidate.title || activeCandidate.model}\n` : ""}
麻烦帮忙确认：
1. 是否为上述完整型号和规格，不是相近或替代型号？
2. 当前是否有现货，多久可以发出？
3. 单价和总价是多少，是否含税？
4. 可以开普票还是专票，税率是多少？
5. 发往${destination || "【收货地区】"}是否包邮？如不包邮，运费是多少？

谢谢。`
    : "";

  const saveReplyToCandidate = () => {
    if (!replySummary || !activeCandidate) {
      showToast("请先选择候选并解析回复");
      return;
    }
    setCandidates((current) =>
      current.map((candidate) =>
        candidate.id === activeCandidate.id
          ? {
              ...candidate,
              stock: replySummary.stock,
              invoice: replySummary.invoice,
              shipping: replySummary.shipping,
              price:
                replySummary.price === "未提及"
                  ? candidate.price
                  : replySummary.price,
              remark: replyText.trim(),
            }
          : candidate,
      ),
    );
    showToast("客服回复已保存");
  };

  const saveTask = () => {
    if (!products.length) {
      showToast("当前没有可保存的产品");
      return;
    }
    const saved: SavedTask = {
      id: newId(),
      title:
        taskTitle.trim() ||
        `${products[0]?.name ?? "采购任务"} · ${new Date().toLocaleDateString("zh-CN")}`,
      description,
      destination,
      savedAt: new Date().toISOString(),
      products,
      candidates,
      rawOcr,
      analysisNotes,
    };
    const next = [saved, ...history].slice(0, 30);
    setHistory(next);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    showToast("任务已保存到本机");
  };

  const loadTask = (task: SavedTask) => {
    setTaskTitle(task.title);
    setDescription(task.description);
    setDestination(task.destination);
    setProducts(task.products);
    setCandidates(task.candidates);
    setRawOcr(task.rawOcr);
    setAnalysisNotes(task.analysisNotes);
    setSelectedProductId(task.products[0]?.id ?? "");
    setHistoryOpen(false);
    setStep("products");
    showToast("已打开历史任务");
  };

  const deleteSavedTask = (id: string) => {
    const next = history.filter((task) => task.id !== id);
    setHistory(next);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  };

  const startNewTask = () => {
    if (
      products.length &&
      !window.confirm("开始新任务会清空当前未保存的页面内容，是否继续？")
    ) {
      return;
    }
    uploads.forEach((upload) => URL.revokeObjectURL(upload.preview));
    setStep("request");
    setTaskTitle("");
    setDescription("");
    setDestination("");
    setUploads([]);
    setProducts([]);
    setCandidates([]);
    setRawOcr("");
    setAnalysisNotes([]);
    setSelectedProductId("");
    setReplyText("");
    setReplySummary(null);
    setActiveCandidateId("");
    window.localStorage.removeItem(STORAGE_KEY);
  };

  const exportCsv = () => {
    if (!products.length) {
      showToast("没有可导出的记录");
      return;
    }
    const header = [
      "任务",
      "品名",
      "品牌",
      "需求型号",
      "数量",
      "关键规格",
      "候选商品",
      "店铺",
      "候选型号",
      "价格",
      "库存",
      "发票",
      "运费",
      "链接",
      "备注",
    ];
    const rows = products.flatMap((product) => {
      const related = candidates.filter(
        (candidate) => candidate.productId === product.id,
      );
      const items = related.length
        ? related
        : [
            {
              title: "",
              shop: "",
              model: "",
              price: "",
              stock: "",
              invoice: "",
              shipping: "",
              url: "",
              remark: "",
            },
          ];
      return items.map((candidate) => [
        taskTitle,
        product.name,
        product.brand,
        product.model,
        product.quantity,
        product.specs,
        candidate.title,
        candidate.shop,
        candidate.model,
        candidate.price,
        candidate.stock,
        candidate.invoice,
        candidate.shipping,
        candidate.url,
        candidate.remark,
      ]);
    });
    const csv = `\uFEFF${[header, ...rows]
      .map((row) => row.map(csvCell).join(","))
      .join("\n")}`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${taskTitle.trim() || "找件记录"}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const currentStepIndex = STEPS.findIndex((item) => item.id === step);
  const sourceLabel: Record<EvidenceSource, string> = {
    both: "图文一致",
    description: "客户描述",
    image: "图片识别",
    manual: "人工添加",
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <button className="brand-lockup" onClick={() => setStep("request")}>
          <span className="brand-mark" aria-hidden="true">
            件
          </span>
          <span>
            <small>工业零件采购</small>
            <strong>找件助手</strong>
          </span>
        </button>
        <div className="header-actions">
          <button onClick={() => setHistoryOpen(true)}>
            历史记录{history.length ? ` ${history.length}` : ""}
          </button>
          <button className="new-task-button" onClick={startNewTask}>
            新任务
          </button>
        </div>
      </header>

      <nav className="stepper" aria-label="工作流程">
        {STEPS.map((item, index) => (
          <button
            key={item.id}
            className={`${step === item.id ? "active" : ""} ${
              index < currentStepIndex ? "complete" : ""
            }`}
            onClick={() => setStep(item.id)}
            disabled={item.id !== "request" && products.length === 0}
          >
            <span>{index + 1}</span>
            <div>
              <strong>{item.label}</strong>
              <small>{item.hint}</small>
            </div>
          </button>
        ))}
      </nav>

      <div className="content-wrap">
        {step === "request" && (
          <section className="panel">
            <div className="section-heading compact">
              <div>
                <p className="kicker">新建采购任务</p>
                <h1>客户需要找什么？</h1>
                <p>图片和文字描述可以只提供一种，也可以一起提供。</p>
              </div>
            </div>

            <div className="request-grid">
              <label className="field full">
                <span>任务名称 <small>选填，方便以后查找</small></span>
                <input
                  value={taskTitle}
                  onChange={(event) => setTaskTitle(event.target.value)}
                  placeholder="例如：7月28日喷涂机备件"
                />
              </label>

              <label className="field full">
                <span>客户文字描述</span>
                <textarea
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  rows={6}
                  placeholder={"粘贴客户的微信、邮件或采购清单，例如：\n静电喷涂轨道滑块，品牌 INA，型号 KWSZ25-V1-G3，数量4个。"}
                />
                <small className="field-help">
                  客户明确写出的型号和规格优先于图片识别结果。
                </small>
              </label>

              <label className="field full">
                <span>收货地区 <small>选填，用于询问运费</small></span>
                <input
                  value={destination}
                  onChange={(event) => setDestination(event.target.value)}
                  placeholder="例如：浙江宁波"
                />
              </label>
            </div>

            <div className="divider"><span>客户图片</span></div>

            <label className="upload-zone">
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={onFilesSelected}
                aria-label="选择客户图片"
              />
              <span className="upload-icon">＋</span>
              <span>
                <strong>拍照或选择图片</strong>
                <small>最多8张；支持截图、表格、铭牌和商品图</small>
              </span>
            </label>

            {uploads.length > 0 && (
              <div className="upload-grid">
                {uploads.map((upload, index) => (
                  <figure key={upload.id}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={upload.preview} alt={`客户图片 ${index + 1}`} />
                    <button onClick={() => removeUpload(upload.id)} aria-label="删除图片">
                      ×
                    </button>
                    <figcaption>图片 {index + 1}</figcaption>
                  </figure>
                ))}
              </div>
            )}

            {ocrBusy && (
              <div className="progress-box" aria-live="polite">
                <div>
                  <span>{ocrStatus}</span>
                  <strong>{ocrProgress}%</strong>
                </div>
                <progress max="100" value={ocrProgress} />
              </div>
            )}

            <button
              className="primary-button full-button"
              onClick={analyzeRequest}
              disabled={ocrBusy || (!description.trim() && !uploads.length)}
            >
              {ocrBusy ? "正在综合分析…" : "分析客户需求"}
            </button>

            <p className="privacy-note">
              图片文字在当前设备识别；系统会合并图文信息，但最终型号仍需人工核对。
            </p>

            {products.length > 0 && (
              <button className="resume-card" onClick={() => setStep("products")}>
                <span>
                  <strong>继续当前任务</strong>
                  <small>{products.length}种产品 · {candidates.length}个候选</small>
                </span>
                <b>→</b>
              </button>
            )}
          </section>
        )}

        {step !== "request" && products.length > 0 && (
          <>
            <div className="task-summary">
              <div>
                <span>{taskTitle || "当前采购任务"}</span>
                <strong>{products.length}种产品</strong>
              </div>
              <div>
                <span>待确认</span>
                <strong className={unresolvedCount ? "attention" : ""}>
                  {unresolvedCount}
                </strong>
              </div>
              <div>
                <span>候选商品</span>
                <strong>{candidates.length}</strong>
              </div>
            </div>

            <div className="product-switcher" role="tablist" aria-label="选择产品">
              {products.map((product, index) => (
                <button
                  key={product.id}
                  className={selectedProduct?.id === product.id ? "active" : ""}
                  onClick={() => {
                    setSelectedProductId(product.id);
                    setReplySummary(null);
                    setReplyText("");
                    setActiveCandidateId("");
                  }}
                  role="tab"
                >
                  <span>{index + 1}</span>
                  <div>
                    <strong>{product.name}</strong>
                    <small>{product.model || "无明确型号"}</small>
                  </div>
                  {product.confirmed && !product.blockers.length && <b>✓</b>}
                </button>
              ))}
            </div>
          </>
        )}

        {step === "products" && selectedProduct && (
          <section className="panel">
            <div className="section-heading product-heading">
              <div>
                <p className="kicker">核对第 {products.findIndex((item) => item.id === selectedProduct.id) + 1} 项</p>
                <h1>确认产品信息</h1>
                <p>准确的完整型号比外观相似更重要。</p>
              </div>
              <div
                className="confidence-ring"
                style={{ "--score": selectedProduct.confidence } as CSSProperties}
              >
                <strong>{selectedProduct.confidence}</strong>
                <span>信息完整度</span>
              </div>
            </div>

            <div className={`evidence-banner ${selectedProduct.evidence}`}>
              <strong>{sourceLabel[selectedProduct.evidence]}</strong>
              <span>
                {selectedProduct.evidence === "both"
                  ? "客户描述与图片中都找到了这项信息"
                  : selectedProduct.evidence === "description"
                    ? "主要依据客户提供的文字"
                    : selectedProduct.evidence === "image"
                      ? "主要依据图片OCR，请仔细核对字符"
                      : "这项产品由工作人员补充"}
              </span>
            </div>

            {analysisNotes.length > 0 && (
              <div className="analysis-notes">
                {analysisNotes.map((note) => <p key={note}>{note}</p>)}
              </div>
            )}

            {selectedProduct.blockers.length > 0 && (
              <div className="blocker-list">
                <strong>搜索前请确认</strong>
                {selectedProduct.blockers.map((blocker) => (
                  <div key={blocker}>
                    <span>{blocker}</span>
                    <button onClick={() => resolveBlocker(selectedProduct.id, blocker)}>
                      已确认
                    </button>
                  </div>
                ))}
                {selectedProduct.suggestedModels.length > 0 && (
                  <div className="suggestions">
                    <span>可能的完整型号</span>
                    {selectedProduct.suggestedModels.map((model) => (
                      <button
                        key={model}
                        onClick={() =>
                          updateProduct(selectedProduct.id, "model", model)
                        }
                      >
                        {model}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="form-grid">
              <label className="field">
                <span>品名</span>
                <input
                  value={selectedProduct.name}
                  onChange={(event) =>
                    updateProduct(selectedProduct.id, "name", event.target.value)
                  }
                />
              </label>
              <label className="field">
                <span>品牌</span>
                <input
                  value={selectedProduct.brand}
                  onChange={(event) =>
                    updateProduct(selectedProduct.id, "brand", event.target.value)
                  }
                />
              </label>
              <label className="field">
                <span>完整型号</span>
                <input
                  className="model-input"
                  value={selectedProduct.model}
                  onChange={(event) =>
                    updateProduct(selectedProduct.id, "model", event.target.value)
                  }
                  placeholder="没有型号可留空"
                />
              </label>
              <label className="field">
                <span>数量</span>
                <input
                  value={selectedProduct.quantity}
                  onChange={(event) =>
                    updateProduct(selectedProduct.id, "quantity", event.target.value)
                  }
                />
              </label>
              <label className="field full">
                <span>关键规格</span>
                <textarea
                  rows={4}
                  value={selectedProduct.specs}
                  onChange={(event) =>
                    updateProduct(selectedProduct.id, "specs", event.target.value)
                  }
                  placeholder="尺寸、电压、接口、精度、材质等"
                />
              </label>
              <label className="field full">
                <span>产品类别</span>
                <input
                  value={selectedProduct.category}
                  onChange={(event) =>
                    updateProduct(selectedProduct.id, "category", event.target.value)
                  }
                />
              </label>
            </div>

            {uploads.length > 0 && (
              <details className="source-details">
                <summary>查看客户原图（{uploads.length}张）</summary>
                <div className="reference-images">
                  {uploads.map((upload, index) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={upload.id} src={upload.preview} alt={`客户原图 ${index + 1}`} />
                  ))}
                </div>
              </details>
            )}

            {rawOcr && (
              <details className="source-details">
                <summary>查看图片识别原文</summary>
                <textarea
                  rows={7}
                  value={rawOcr}
                  onChange={(event) => setRawOcr(event.target.value)}
                />
              </details>
            )}

            <label className="confirm-row">
              <input
                type="checkbox"
                checked={selectedProduct.confirmed}
                onChange={(event) =>
                  updateProduct(selectedProduct.id, "confirmed", event.target.checked)
                }
              />
              <span>
                <strong>我已核对这项产品</strong>
                <small>型号、品牌、数量和关键规格可以用于搜索</small>
              </span>
            </label>

            <div className="bottom-actions">
              <div>
                <button className="text-button" onClick={addBlankProduct}>
                  ＋ 添加产品
                </button>
                <button
                  className="text-button danger"
                  onClick={() => deleteProduct(selectedProduct.id)}
                >
                  删除此项
                </button>
              </div>
              <button className="primary-button" onClick={() => setStep("source")}>
                开始找货 →
              </button>
            </div>
          </section>
        )}

        {step === "source" && selectedProduct && (
          <section className="panel">
            <div className="section-heading compact">
              <div>
                <p className="kicker">寻找对应商品</p>
                <h1>{selectedProduct.name}</h1>
                <p>
                  先用完整型号搜索；型号不明确时，再加入品名和关键规格。
                </p>
              </div>
              <span className="count-chip">{selectedCandidates.length} 个候选</span>
            </div>

            {(!selectedProduct.confirmed || selectedProduct.blockers.length > 0) && (
              <div className="inline-warning">
                当前需求仍有未确认项，候选最高只能标记为“需要核对”。
              </div>
            )}

            <div className="query-list">
              {buildQueries(selectedProduct).map((query, index) => (
                <article key={query}>
                  <span>{index + 1}</span>
                  <div>
                    <small>{index === 0 ? "优先搜索" : "补充搜索"}</small>
                    <strong>{query}</strong>
                  </div>
                  <div className="query-actions">
                    <button onClick={() => copyText(query)}>复制</button>
                    <a
                      href={`https://s.taobao.com/search?q=${encodeURIComponent(query)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      淘宝
                    </a>
                    <a
                      href={`https://s.1688.com/selloffer/offer_search.htm?keywords=${encodeURIComponent(query)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      1688
                    </a>
                  </div>
                </article>
              ))}
            </div>

            <div className="image-search-tip">
              <span>图</span>
              <div>
                <strong>没有明确型号时</strong>
                <p>在淘宝使用“拍立淘”上传客户原图，再回到这里记录候选商品。</p>
              </div>
            </div>

            <div className="subsection-title">
              <div>
                <span>记录候选</span>
                <strong>把淘宝商品信息填进来</strong>
              </div>
            </div>

            <div className="candidate-form">
              <label className="field full">
                <span>商品标题</span>
                <input
                  value={candidateDraft.title}
                  onChange={(event) =>
                    setCandidateDraft((current) => ({
                      ...current,
                      title: event.target.value,
                    }))
                  }
                  placeholder="粘贴淘宝商品标题"
                />
              </label>
              <label className="field">
                <span>店铺</span>
                <input
                  value={candidateDraft.shop}
                  onChange={(event) =>
                    setCandidateDraft((current) => ({
                      ...current,
                      shop: event.target.value,
                    }))
                  }
                  placeholder="店铺名称"
                />
              </label>
              <label className="field">
                <span>候选型号</span>
                <input
                  className="model-input"
                  value={candidateDraft.model}
                  onChange={(event) =>
                    setCandidateDraft((current) => ({
                      ...current,
                      model: event.target.value,
                    }))
                  }
                  placeholder="商品页面上的完整型号"
                />
              </label>
              <label className="field">
                <span>价格</span>
                <input
                  value={candidateDraft.price}
                  onChange={(event) =>
                    setCandidateDraft((current) => ({
                      ...current,
                      price: event.target.value,
                    }))
                  }
                  placeholder="例如：¥168"
                />
              </label>
              <label className="field">
                <span>商品链接</span>
                <input
                  value={candidateDraft.url}
                  onChange={(event) =>
                    setCandidateDraft((current) => ({
                      ...current,
                      url: event.target.value,
                    }))
                  }
                  placeholder="粘贴链接"
                />
              </label>
              <label className="field full">
                <span>页面规格</span>
                <textarea
                  rows={3}
                  value={candidateDraft.specs}
                  onChange={(event) =>
                    setCandidateDraft((current) => ({
                      ...current,
                      specs: event.target.value,
                    }))
                  }
                  placeholder="尺寸、电压、接口、材质等"
                />
              </label>
              <button className="primary-button full-button" onClick={addCandidate}>
                加入比较
              </button>
            </div>

            {selectedCandidates.length > 0 ? (
              <div className="candidate-list">
                {selectedCandidates.map(({ candidate, evaluation }, index) => (
                  <article
                    className={`candidate-card ${evaluation.status}`}
                    key={candidate.id}
                  >
                    <div className="candidate-top">
                      <span className="rank">#{index + 1}</span>
                      <div>
                        <small>{candidate.shop || "店铺未填写"}</small>
                        <h3>{candidate.title || candidate.model}</h3>
                      </div>
                      <div className="score">
                        <strong>{evaluation.score}</strong>
                        <span>匹配分</span>
                      </div>
                    </div>
                    <div className="candidate-meta">
                      <span>型号：{candidate.model || "待确认"}</span>
                      <span>价格：{candidate.price || "待询问"}</span>
                    </div>
                    <div className="reason-list">
                      {evaluation.reasons.map((reason) => (
                        <span key={reason}>{reason}</span>
                      ))}
                    </div>
                    <div className="candidate-status">
                      <strong>
                        {evaluation.status === "strong"
                          ? "优先联系"
                          : evaluation.status === "reject"
                            ? "型号不符"
                            : "需要核对"}
                      </strong>
                      <div>
                        {candidate.url && (
                          <a href={candidate.url} target="_blank" rel="noreferrer">
                            打开商品
                          </a>
                        )}
                        <button
                          onClick={() => {
                            setActiveCandidateId(candidate.id);
                            setStep("quote");
                          }}
                        >
                          联系店家
                        </button>
                        <button
                          className="danger"
                          onClick={() => deleteCandidate(candidate.id)}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="empty-state">
                <span>候选</span>
                <strong>还没有记录商品</strong>
                <p>在淘宝找到可能一致的商品后，把标题、型号和规格填到上面。</p>
              </div>
            )}

            <div className="bottom-actions end">
              <button className="primary-button" onClick={() => setStep("quote")}>
                去询价 →
              </button>
            </div>
          </section>
        )}

        {step === "quote" && selectedProduct && (
          <section className="panel">
            <div className="section-heading compact">
              <div>
                <p className="kicker">联系店家</p>
                <h1>询价并记录回复</h1>
                <p>复制询价内容到淘宝客服，再把回复粘贴回来。</p>
              </div>
            </div>

            {selectedCandidates.length > 0 && (
              <label className="field candidate-select">
                <span>正在联系的候选商品</span>
                <select
                  value={activeCandidate?.id ?? ""}
                  onChange={(event) => {
                    setActiveCandidateId(event.target.value);
                    setReplyText("");
                    setReplySummary(null);
                  }}
                >
                  {selectedCandidates.map(({ candidate }, index) => (
                    <option value={candidate.id} key={candidate.id}>
                      候选{index + 1} · {candidate.shop || candidate.title || candidate.model}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="message-card">
              <div>
                <span>发给淘宝客服</span>
                <button onClick={() => copyText(inquiryText)}>复制询价内容</button>
              </div>
              <pre>{inquiryText}</pre>
            </div>

            <div className="reply-box">
              <div className="subsection-title">
                <div>
                  <span>客服回复</span>
                  <strong>粘贴后自动整理</strong>
                </div>
              </div>
              <textarea
                rows={7}
                value={replyText}
                onChange={(event) => {
                  setReplyText(event.target.value);
                  setReplySummary(null);
                }}
                placeholder="把客服回复完整粘贴到这里……"
              />
              <button
                className="secondary-button full-button"
                disabled={!replyText.trim()}
                onClick={() => setReplySummary(parseReply(replyText))}
              >
                整理客服回复
              </button>
            </div>

            {replySummary && (
              <div className="reply-summary">
                <article>
                  <span>库存</span>
                  <strong>{replySummary.stock}</strong>
                </article>
                <article>
                  <span>价格</span>
                  <strong>{replySummary.price}</strong>
                </article>
                <article>
                  <span>发票</span>
                  <strong>{replySummary.invoice}</strong>
                </article>
                <article>
                  <span>运费</span>
                  <strong>{replySummary.shipping}</strong>
                </article>
                <div className={replySummary.missing.length ? "missing-box" : "complete-box"}>
                  <strong>
                    {replySummary.missing.length
                      ? `还要追问：${replySummary.missing.join("、")}`
                      : "关键信息已齐全"}
                  </strong>
                </div>
                {activeCandidate && (
                  <button
                    className="primary-button full-button"
                    onClick={saveReplyToCandidate}
                  >
                    保存到当前候选
                  </button>
                )}
              </div>
            )}

            {selectedCandidates.length > 0 && (
              <div className="quote-table">
                <div className="subsection-title">
                  <div>
                    <span>当前产品</span>
                    <strong>询价汇总</strong>
                  </div>
                </div>
                {selectedCandidates.map(({ candidate, evaluation }) => (
                  <article key={candidate.id}>
                    <div>
                      <strong>{candidate.shop || candidate.title || candidate.model}</strong>
                      <small>匹配 {evaluation.score}分</small>
                    </div>
                    <span>{candidate.price || "价格待询"}</span>
                    <span>{candidate.stock}</span>
                    <span>{candidate.invoice}</span>
                    <span>{candidate.shipping}</span>
                  </article>
                ))}
              </div>
            )}

            <div className="finish-card">
              <div>
                <strong>保存这次找件记录</strong>
                <p>记录保存在当前手机浏览器中，也可以导出CSV报价表。</p>
              </div>
              <div>
                <button className="secondary-button" onClick={exportCsv}>
                  导出CSV
                </button>
                <button className="primary-button" onClick={saveTask}>
                  保存任务
                </button>
              </div>
            </div>
          </section>
        )}
      </div>

      <footer>
        <span>找件助手</span>
        <p>型号与关键规格须经工作人员确认后方可报价</p>
      </footer>

      {historyOpen && (
        <div className="modal-backdrop" onClick={() => setHistoryOpen(false)}>
          <section className="history-panel" onClick={(event) => event.stopPropagation()}>
            <div className="modal-heading">
              <div>
                <small>本机记录</small>
                <h2>历史任务</h2>
              </div>
              <button onClick={() => setHistoryOpen(false)} aria-label="关闭">
                ×
              </button>
            </div>
            {history.length ? (
              <div className="history-list">
                {history.map((task) => (
                  <article key={task.id}>
                    <button className="history-main" onClick={() => loadTask(task)}>
                      <strong>{task.title}</strong>
                      <span>
                        {new Date(task.savedAt).toLocaleString("zh-CN")} · {task.products.length}种产品
                      </span>
                    </button>
                    <button
                      className="history-delete"
                      onClick={() => deleteSavedTask(task.id)}
                    >
                      删除
                    </button>
                  </article>
                ))}
              </div>
            ) : (
              <div className="empty-state">
                <span>记录</span>
                <strong>还没有保存过任务</strong>
                <p>完成询价后点击“保存任务”，以后可以在这里继续查看。</p>
              </div>
            )}
          </section>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </main>
  );
}
