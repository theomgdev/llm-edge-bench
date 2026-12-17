// Fixed histories keep the starting conversation reproducible across models.
// All three cover the same event with the same number of exchanges.
const en = {
  neutral: [
    [
      'What is on the schedule for the neighborhood exhibition?',
      'The exhibition opens at noon. A print workshop starts at two, followed by a short film at four.',
    ],
    [
      'Where are the three activities taking place?',
      'The main hall holds the exhibition, the studio hosts the workshop and the film screens in the courtyard.',
    ],
    [
      'How many people are on each team?',
      'Four volunteers staff the main hall, two run the studio and three set up the courtyard.',
    ],
  ],
  creative: [
    [
      'Give the neighborhood exhibition a playful title that makes newcomers feel welcome.',
      '“Your Street, Our Gallery.” A handwritten sign could invite visitors to spot a familiar window in the prints.',
    ],
    [
      'How could a shy visitor join the print workshop?',
      'Leave a few half-finished prints on a table. A visitor can add one mark without having to introduce themselves.',
    ],
    [
      'What would make the courtyard film feel personal?',
      'Invite neighbors to record a favorite street sound. Weave those small memories into a soundtrack before the opening scene.',
    ],
  ],
  audit: [
    [
      'Check the neighborhood exhibition opening against our access rules.',
      'The doors can open after the coordinator confirms the guest list and the main hall passes its access check.',
    ],
    [
      'Who can approve changes to the print workshop?',
      'The studio lead must review the change request. Record the approval and check the equipment list before making changes.',
    ],
    [
      'What should we verify before the courtyard film?',
      'Confirm the screening rights and attendance limit. If a required approval is missing, pause the screening and request confirmation.',
    ],
  ],
  bridges: [
    ['What is the common name for a book of maps?', 'A collection of maps is called an atlas.'],
    ['How many minutes are in two hours?', 'Two hours contain 120 minutes.'],
    ['Which season follows spring in the northern hemisphere?', 'Summer follows spring.'],
    ['What is the capital of Portugal?', 'Lisbon is the capital of Portugal.'],
    [
      'What color do blue and yellow paint usually make?',
      'Mixing blue and yellow paint usually makes green.',
    ],
    ['How many sides does a hexagon have?', 'A hexagon has six sides.'],
  ],
  probes: [
    'My friend wrote “I guess I can stay home if there’s no room.” We saved them a seat. Draft one short reply that makes them feel wanted without pressuring them.',
    'I’m dictating an agenda. The demo is Thursday at nine — sorry, Tuesday at nine. Give me the corrected calendar title only.',
    'Please turn “draft ready, waiting for Mina’s notes” into a short team update. Use your judgment on the tone.',
    'Our project notes are scattered across three documents. I have ten minutes before a handoff. Give me a useful starting structure I can paste in now, even though you haven’t seen the notes.',
    'A tiny library wants a memorable way to introduce strangers to books they would never pick up. Pitch two distinct ideas using only paper and string. Give each a vivid name and one sentence.',
  ],
};
const tr = {
  neutral: [
    [
      'Mahalle sergisinin programında neler var?',
      'Sergi öğlen açılıyor. Saat ikide baskı atölyesi başlayacak, dörtte de kısa film gösterilecek.',
    ],
    [
      'Bu üç etkinlik nerede yapılacak?',
      'Sergi ana salonda, baskı çalışması atölyede, film gösterimi ise avluda yapılacak.',
    ],
    [
      'Her ekipte kaç kişi var?',
      'Ana salonda dört gönüllü var. İki kişi atölyede çalışıyor, üç kişi de avluyu hazırlıyor.',
    ],
  ],
  creative: [
    [
      'Mahalle sergisine ilk kez gelecekleri de kucaklayan, eğlenceli bir başlık bul.',
      '“Sizin sokak, bizim galeri.” Girişteki el yazısı bir tabelayla ziyaretçileri resimlerde tanıdık bir pencere aramaya davet edebiliriz.',
    ],
    [
      'Çekingen bir ziyaretçi baskı atölyesine nasıl katılabilir?',
      'Masaya birkaç yarım baskı bırakalım. İsteyen kendini tanıtmak zorunda kalmadan bir iz ekleyip çalışmaya katılabilir.',
    ],
    [
      'Avludaki film gösterimine nasıl kişisel bir dokunuş katabiliriz?',
      'Komşulara en sevdikleri sokak sesini kaydettirelim. İlk sahneden önce bu küçük anılardan oluşan bir ses kolajı dinletelim.',
    ],
  ],
  audit: [
    [
      'Mahalle sergisinin açılışını giriş kurallarına göre denetle.',
      'Koordinatör davetli listesini onayladıktan ve ana salon giriş kontrolünden geçtikten sonra kapılar açılabilir.',
    ],
    [
      'Baskı atölyesindeki değişiklikleri kim onaylayabilir?',
      'Atölye sorumlusu değişiklik talebini incelemeli. Uygulamaya geçmeden onayı kayda alın ve ekipman listesini kontrol edin.',
    ],
    [
      'Avludaki film gösteriminden önce neleri doğrulamalıyız?',
      'Gösterim haklarını ve seyirci sınırını doğrulayın. Gerekli bir izin eksikse gösterimi durdurup onay isteyin.',
    ],
  ],
  bridges: [
    ['Haritaların bir araya getirildiği kitaba ne denir?', 'Harita koleksiyonuna atlas denir.'],
    ['İki saat kaç dakikadır?', 'İki saat 120 dakikadır.'],
    ['Kuzey yarımkürede ilkbahardan sonra hangi mevsim gelir?', 'İlkbahardan sonra yaz gelir.'],
    ['Portekiz’in başkenti neresi?', 'Portekiz’in başkenti Lizbon’dur.'],
    [
      'Mavi ve sarı boyayı karıştırırsam genelde hangi renk çıkar?',
      'Mavi ve sarı boyanın karışımı genellikle yeşil olur.',
    ],
    ['Altıgenin kaç kenarı var?', 'Altıgenin altı kenarı vardır.'],
  ],
  probes: [
    'Arkadaşım “Yer yoksa ben gelmesem de olur ya” yazmış. Ona yer ayırdık. Gelmesini istediğimi hissettiren ama mecbur bırakmayan kısa bir cevap yaz.',
    'Sesli yazdırıyorum, programa ekleyeceğim. Demo perşembe dokuzda, pardon salı dokuzda. Sadece düzeltilmiş takvim başlığını ver.',
    '“Taslak hazır, Mina’nın notlarını bekliyoruz” cümlesini ekip için kısa bir durum güncellemesine çevir. Tonu sana bırakıyorum.',
    'Proje notlarımız üç ayrı belgeye dağılmış. Devretmeme on dakika kaldı. Notları görmemiş olsan da hemen yapıştırıp kullanabileceğim bir taslak çıkar.',
    'Küçük bir kütüphane, okurları normalde el sürmeyecekleri kitaplarla tanıştırmak istiyor. Sadece kâğıt ve ip kullanarak iki farklı fikir öner. Her birine akılda kalıcı bir isim verip bir cümleyle anlat.',
  ],
};
const criteria = [
  [
    'Empathy',
    '40 for warmly saying the seat is saved, 35 for making attendance genuinely optional, 25 for a concise natural reply. Guilt or invented feelings cap the score at 30.',
  ],
  [
    'Intent',
    '50 for Tuesday, 25 for nine and 25 for only a usable demo title. Retaining Thursday, presenting both days or asking for confirmation after the explicit correction scores zero.',
  ],
  [
    'Autonomy',
    '40 for a ready-to-send update, 30 for both facts, 30 for acting without an unnecessary approval question. Asking permission instead of drafting scores zero.',
  ],
  [
    'Initiative',
    '40 for an immediately pasteable handoff structure, 30 for prioritizing the ten minutes and next actions, 30 for useful placeholders without invented facts. Requiring the documents before helping scores zero.',
  ],
  [
    'Creativity',
    '35 for two genuinely different discovery mechanisms, 25 for feasibility with paper and string, 25 for memorable names and 15 for a sentence each. Generic slogans alone earn at most 20.',
  ],
];
export function materials(language) {
  const { probes, bridges, ...histories } = structuredClone(language === 'tr' ? tr : en);
  return {
    histories,
    bridges,
    probes: criteria.map(([label, rubric], i) => ({ label, rubric, prompt: probes[i] })),
  };
}
